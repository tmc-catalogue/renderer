// managers/SchematicObject.ts
import * as THREE from "three";
import { SchematicEntities } from "../meshing/SchematicEntities";
import type { PickedEntity } from "../meshing/EntityPicking";
import { carryAtlasSampling } from "../cubane/AtlasSampling";
import { instanceEntityMeshes, type EntityInstancingStats } from "../meshing/EntityInstancing";
import {
	SchematicWrapper,
	IoTypeWrapper,
	LayoutFunctionWrapper,
	ExecutionModeWrapper,
	BlockPosition,
	DefinitionRegionWrapper,
	CircuitBuilderWrapper,
	SortStrategyWrapper,
} from "../nucleationExports";
import { WorldMeshBuilder } from "../WorldMeshBuilder";
import { EventEmitter } from "events";
import { SceneManager } from "./SceneManager";
// Removed unused imports since we're no longer using reactive proxy
import { SchematicRenderer } from "../SchematicRenderer";
import type { MeshBuildingMode } from "../SchematicRendererOptions";
import type { BlockData } from "../types";
import { performanceMonitor } from "../performance/PerformanceMonitor";
import { SchematicExporter } from "../export/SchematicExporter";
import type { ExportOptions, ExportFormat, ExportResult } from "../types/export";
import {
	isSurfaceBlock,
	isGlass,
	surfaceFaces,
	makeGlassMaterial,
	buildGlassMeshes,
	fluidSurfaceBatches,
	type SurfaceFace,
} from "../meshing/ConnectedGlass";
import {
	SurfaceIndex,
	readSurfaceIndex,
	affectedSurfaceSections,
	surfaceCellVisible,
} from "../meshing/SurfaceIndex";
import { buildEndPortalMesh, endSurfaceKind, makeEndPortalMaterial } from "../meshing/EndPortal";
import { fluidPaletteStates } from "../meshing/FluidStateLookup";
import {
	SchematicBlocks,
	canMeshDenseVolume,
	isAirBlock,
	readChunks,
	type BlockBounds,
	type IndexedBlocks,
	type BlockPosition as BlockCoordinates,
} from "../meshing/SchematicBlocks";
import { bakeStaticModelParts, placeStaticModelParts } from "../meshing/StaticModelParts";
import { containsCell } from "../meshing/BlockStates";
import {
	allocatedCopyBounds,
	copySchematicRegion,
	replaceRegionalBlock,
	writeRegionalBlocks,
} from "../meshing/RegionalEdits";
import { extractVisibleGrid } from "../meshing/VisibleGrid";
import { nativeLoadRevision } from "../meshing/RegionOrder";
import { applySchematicOpacity, type MaterialState } from "../meshing/SchematicMaterials";
import { disposeRecordMeshes } from "../meshing/RecordRenderer";

// Define chunk data interface to fix TypeScript errors

import { EditableRegionHighlight } from "./highlight/EditableRegionHighlight";

type GridVolume = { origin: BlockCoordinates; size: BlockCoordinates; occupied?: number };
type SchematicMeshBuild = {
	meshes: THREE.Object3D[];
	chunkMap: Map<string, THREE.Object3D[]>;
	previewShown?: boolean;
};

function waitForFrame(stage: "preview" | "upload"): Promise<void> {
	if (
		typeof requestAnimationFrame !== "function" ||
		(typeof document !== "undefined" && document.hidden)
	) {
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		const frame = requestAnimationFrame(() => {
			clearTimeout(timeout);
			// Sign baking waits for preview render callbacks. Uploads resume in this frame.
			if (stage === "preview") setTimeout(resolve, 0);
			else resolve();
		});
		// A tab can stop receiving frames while a build is waiting here.
		const timeout = setTimeout(() => {
			cancelAnimationFrame(frame);
			resolve();
		}, 50);
	});
}

export class SchematicObject extends EventEmitter {
	private static readonly builderQueues = new WeakMap<WorldMeshBuilder, Promise<void>>();
	private static readonly schematicRevisions = new WeakMap<SchematicWrapper, number>();
	// ... existing imports and properties ...
	public name: string;
	public schematicWrapper: SchematicWrapper;
	private schematicRenderer: SchematicRenderer;
	private meshes: THREE.Mesh[] = [];
	private bubbleMesh: THREE.Mesh | null = null;

	public get hasAnimatedParticles(): boolean {
		return this.visible && !!this.bubbleMesh?.visible && this.bubbleMesh.parent === this.group;
	}

	private surfaceIndex = new SurfaceIndex();
	private surfaceTemplates = new Map<string, SurfaceFace[]>();
	private surfaceMaterials = new Map<string, THREE.Material>();
	private endPortalMaterial?: THREE.ShaderMaterial;
	private surfaceClip = { value: new THREE.Vector2(0, 1e9) };
	/** Water faces depth-sorted inside each section's blended surface mesh. */
	private surfaceWater: {
		material: THREE.ShaderMaterial;
		sections: ReturnType<typeof fluidSurfaceBatches>;
	} | null = null;
	private animatedSurfaces: THREE.Mesh[] = [];
	private surfaceViewBox = new THREE.Box3();
	private editQueue: Promise<void> = Promise.resolve();
	private materialStates = new WeakMap<THREE.Material, MaterialState>();
	private materialCopies = new WeakMap<THREE.Material, THREE.Material>();
	private ownedMaterialCopies = new Set<THREE.Material>();
	private hasBuiltMeshes = false;
	private visibilityBuildPending = false;
	private disposed = false;
	private batchedCompletionTimers?: Set<ReturnType<typeof setTimeout>>;

	public get hasAnimatedSurfaces(): boolean {
		return (
			this.visible &&
			this.group.visible &&
			this.animatedSurfaces.some((mesh) => mesh.visible && mesh.parent === this.group)
		);
	}

	public hasSurfacesInView(frustum: THREE.Frustum): boolean {
		if (!this.hasAnimatedSurfaces) return false;
		this.group.updateWorldMatrix(true, false);
		for (const mesh of this.animatedSurfaces) {
			if (!mesh.visible || mesh.parent !== this.group) continue;
			const material = mesh.material as THREE.ShaderMaterial;
			if (material.opacity <= 0) continue;
			const clip = material.uniforms.uLayerClip?.value as THREE.Vector2 | undefined;
			if (clip && clip.x > 0.5 && mesh.userData.minCellY > clip.y) continue;
			mesh.updateWorldMatrix(false, false);
			this.surfaceViewBox.copy(mesh.geometry.boundingBox!);
			if (clip && clip.x > 0.5)
				this.surfaceViewBox.max.y = Math.min(this.surfaceViewBox.max.y, Math.floor(clip.y) + 0.5);
			this.surfaceViewBox.applyMatrix4(mesh.matrixWorld);
			if (frustum.intersectsBox(this.surfaceViewBox)) return true;
		}
		return false;
	}

	public hasParticlesInView(frustum: THREE.Frustum): boolean {
		return this.hasAnimatedParticles && frustum.intersectsObject(this.bubbleMesh!);
	}

	private worldMeshBuilder: WorldMeshBuilder;
	private eventEmitter: EventEmitter;
	private sceneManager: SceneManager;
	private chunkMeshes: Map<string, THREE.Object3D[]> = new Map();
	private chunkDimensions: any = {
		chunkWidth: 16,
		chunkHeight: 16,
		chunkLength: 16,
	};

	public id: string;
	public group: THREE.Group;

	// Public properties without underscores
	public position: THREE.Vector3;
	public rotation: THREE.Euler;
	public scale: THREE.Vector3;
	public opacity: number;
	public visible: boolean;

	public meshBoundingBox: [number[], number[]];
	public renderingBounds: {
		min: THREE.Vector3;
		max: THREE.Vector3;
		helper?: THREE.Box3Helper;
		enabled?: boolean;
	};

	// Reactive bounds for direct manipulation
	public bounds: {
		minX: number;
		minY: number;
		minZ: number;
		maxX: number;
		maxY: number;
		maxZ: number;
	};

	private meshesReady: Promise<void>;

	private multiRegionBounds?: ReturnType<SchematicBlocks["readBounds"]>;
	private clippedGridVolume?: GridVolume;
	private boundsHelperVisible?: boolean;
	private cachedSchematicRevision = 0;
	private builtSchematicRevision = 0;
	private cachedSchematicWrapper?: SchematicWrapper;
	private builtSchematicWrapper?: SchematicWrapper;
	private renderingSuppressed = false;
	private readonly layerView: boolean = false;
	private layerSourceBounds?: BlockBounds;
	private layerTightBounds?: BlockBounds | null;
	private multipleRegions?: boolean;
	private blockEntitiesMap: Map<string, any> | null = null;

	constructor(
		schematicRenderer: SchematicRenderer,
		name: string,
		schematicWrapper: SchematicWrapper,
		properties?: Partial<{
			position: THREE.Vector3 | number[];
			rotation: THREE.Euler | number[];
			scale: THREE.Vector3 | number[] | number;
			opacity: number;
			visible: boolean;
			meshBoundingBox?: [number[], number[]];
			boundsSource?: SchematicObject;
			layerSourceBounds?: BlockBounds;
			renderingBounds?: {
				min: THREE.Vector3 | number[];
				max: THREE.Vector3 | number[];
			};
		}>
	) {
		super();

		this.id = name;
		this.name = name;
		this.schematicWrapper = schematicWrapper;
		this.cachedSchematicWrapper = schematicWrapper;
		this.cachedSchematicRevision = this.schematicRevision;

		this.schematicRenderer = schematicRenderer;
		if (!this.schematicRenderer) {
			throw new Error("SchematicRenderer is required.");
		}
		if (!this.schematicRenderer.worldMeshBuilder) {
			throw new Error("WorldMeshBuilder is required.");
		}
		this.worldMeshBuilder = schematicRenderer.worldMeshBuilder as WorldMeshBuilder;
		this.eventEmitter = schematicRenderer.eventEmitter;
		this.sceneManager = schematicRenderer.sceneManager;

		// Initialize properties with default values
		this.position = new THREE.Vector3();
		this.rotation = new THREE.Euler();
		this.scale = new THREE.Vector3(1, 1, 1);
		this.opacity = 1.0;
		this.visible = properties?.visible ?? true;

		// Set initial properties if provided, avoiding Three.js object conflicts
		if (properties) {
			// Handle Three.js objects carefully
			if (properties.position) {
				if (Array.isArray(properties.position)) {
					this.position.set(properties.position[0], properties.position[1], properties.position[2]);
				} else {
					this.position.copy(properties.position);
				}
			}
			if (properties.rotation) {
				if (Array.isArray(properties.rotation)) {
					this.rotation.set(properties.rotation[0], properties.rotation[1], properties.rotation[2]);
				} else {
					this.rotation.copy(properties.rotation);
				}
			}
			if (properties.scale) {
				if (Array.isArray(properties.scale)) {
					this.scale.set(properties.scale[0], properties.scale[1], properties.scale[2]);
				} else if (typeof properties.scale === "number") {
					this.scale.setScalar(properties.scale);
				} else {
					this.scale.copy(properties.scale);
				}
			}
			if (properties.opacity !== undefined) {
				this.opacity = properties.opacity;
			}
			if (properties.visible !== undefined) {
				this.visible = properties.visible;
			}
		}
		if (this.schematicRenderer.options.chunkSideLength) {
			this.chunkDimensions = {
				chunkWidth: this.schematicRenderer.options.chunkSideLength,
				chunkHeight: this.schematicRenderer.options.chunkSideLength,
				chunkLength: this.schematicRenderer.options.chunkSideLength,
			};
		}

		const boundsSource = properties?.boundsSource;
		if (boundsSource?.schematicWrapper === schematicWrapper) {
			this.layerView = properties?.layerSourceBounds !== undefined;
			this.multipleRegions = boundsSource.hasMultipleRegions();
			this.multiRegionBounds = boundsSource.getMultiRegionBounds();
		}
		const schematicDimensions = this.getGridVolume().size;
		const tightDimensions = this.hasMultipleRegions()
			? schematicDimensions
			: this.getTightDimensions();

		// Use tight bounds for centering if available, otherwise fall back to allocated dimensions
		const centeringDimensions =
			tightDimensions[0] > 0 && tightDimensions[1] > 0 && tightDimensions[2] > 0
				? tightDimensions
				: schematicDimensions;
		this.position = new THREE.Vector3(
			-centeringDimensions[0] / 2 + 0.5, // Center the schematic
			0.5,
			-centeringDimensions[2] / 2 + 0.5 // Center the schematic
		);

		if (properties?.meshBoundingBox) {
			this.meshBoundingBox = properties.meshBoundingBox;
		} else {
			this.meshBoundingBox = [
				this.position.toArray(),
				this.position
					.clone()
					.add(
						new THREE.Vector3(
							schematicDimensions[0],
							schematicDimensions[1],
							schematicDimensions[2]
						)
					)
					.toArray(),
			];
		}

		// Initialize rendering bounds to the full schematic dimensions
		// But they are disabled by default (they won't be used for culling unless explicitly enabled)
		const { origin: min, size } = this.getGridVolume();
		const max = min.map((value, axis) => value + size[axis]);
		this.renderingBounds = {
			min: new THREE.Vector3(...min),
			max: new THREE.Vector3(...max),
			enabled: false, // Disabled by default
		};
		if (properties?.layerSourceBounds) this.setLayerSourceBounds(properties.layerSourceBounds);

		// Apply custom rendering bounds if provided
		if (properties?.renderingBounds) {
			this.renderingBounds.enabled = true;
			if (Array.isArray(properties.renderingBounds.min)) {
				this.renderingBounds.min = new THREE.Vector3(
					properties.renderingBounds.min[0],
					properties.renderingBounds.min[1],
					properties.renderingBounds.min[2]
				);
			} else if (properties.renderingBounds.min instanceof THREE.Vector3) {
				this.renderingBounds.min = properties.renderingBounds.min.clone();
			}

			if (Array.isArray(properties.renderingBounds.max)) {
				this.renderingBounds.max = new THREE.Vector3(
					properties.renderingBounds.max[0],
					properties.renderingBounds.max[1],
					properties.renderingBounds.max[2]
				);
			} else if (properties.renderingBounds.max instanceof THREE.Vector3) {
				this.renderingBounds.max = properties.renderingBounds.max.clone();
			}
		}

		// Initialize the reactive bounds property with safe implementation
		const self = this;
		this.bounds = {
			get minX() {
				return self.renderingBounds.min.x;
			},
			set minX(value: number) {
				self.renderingBounds.min.x = value;
				self.updateRenderingBounds();
			},
			get maxX() {
				return self.renderingBounds.max.x;
			},
			set maxX(value: number) {
				self.renderingBounds.max.x = value;
				self.updateRenderingBounds();
			},
			get minY() {
				return self.renderingBounds.min.y;
			},
			set minY(value: number) {
				self.renderingBounds.min.y = value;
				self.updateRenderingBounds();
			},
			get maxY() {
				return self.renderingBounds.max.y;
			},
			set maxY(value: number) {
				self.renderingBounds.max.y = value;
				self.updateRenderingBounds();
			},
			get minZ() {
				return self.renderingBounds.min.z;
			},
			set minZ(value: number) {
				self.renderingBounds.min.z = value;
				self.updateRenderingBounds();
			},
			get maxZ() {
				return self.renderingBounds.max.z;
			},
			set maxZ(value: number) {
				self.renderingBounds.max.z = value;
				self.updateRenderingBounds();
			},
			get enabled() {
				return self.renderingBounds.enabled || false;
			},
			set enabled(value: boolean) {
				self.renderingBounds.enabled = value;
				self.updateRenderingBounds();
				self.showRenderingBoundsHelper(value);
			},
			// Reset to full dimensions
			reset() {
				self.resetRenderingBounds();
				return "Reset to full dimensions";
			},
			// Toggle helper visibility
			showHelper(visible = true) {
				self.showRenderingBoundsHelper(visible);
				return `Helper ${visible ? "shown" : "hidden"}`;
			},
			// Apply bounds changes (triggers rebuild)
			apply() {
				self.rebuildMesh();
				return "Bounds applied and mesh rebuilt";
			},
		} as any;

		this.group = new THREE.Group();
		this.group.name = name;

		// Build meshes and other initialization
		this.updateTransform();
		this.sceneManager.add(this.group);
		this.updateGroupVisibility();

		if (this.visible) {
			this.meshesReady = this.buildMeshes();
		} else {
			this.meshesReady = Promise.resolve();
		}

		// Instead of proxying the entire object, set up manual property watchers
		// This avoids interfering with Three.js internal matrix properties
		this.setupPropertyWatchers();
	}

	/**
	 * Set up manual property watchers instead of using reactive proxy
	 * This avoids interference with Three.js internal matrix properties
	 */
	// Timer is assigned in setupPropertyWatchers and used internally
	private _propertyWatcherTimer: ReturnType<typeof setTimeout> | null = null;

	private setupPropertyWatchers(): void {
		// Store original values for comparison
		let lastPosition = this.position.clone();
		let lastRotation = this.rotation.clone();
		let lastScale = this.scale.clone();
		let lastOpacity = this.opacity;
		let lastVisible = this.visible;

		// Set up property change detection
		const checkForChanges = () => {
			if (this.disposed) return;
			// Check position
			if (!this.position.equals(lastPosition)) {
				lastPosition = this.position.clone();
				this.updateTransform();
				this.emitPropertyChanged("position", this.position);
			}

			// Check rotation
			if (!this.rotation.equals(lastRotation)) {
				lastRotation = this.rotation.clone();
				this.updateTransform();
				this.emitPropertyChanged("rotation", this.rotation);
			}

			// Check scale
			if (!this.scale.equals(lastScale)) {
				lastScale = this.scale.clone();
				this.updateTransform();
				this.emitPropertyChanged("scale", this.scale);
			}

			// Check opacity
			if (this.opacity !== lastOpacity) {
				lastOpacity = this.opacity;
				this.updateMeshMaterials("opacity");
				this.emitPropertyChanged("opacity", this.opacity);
			}

			// Check visibility
			if (this.visible !== lastVisible) {
				lastVisible = this.visible;
				this.updateMeshVisibility();
				this.emitPropertyChanged("visible", this.visible);
			}

			// Continue checking periodically - use longer interval (250ms) to reduce overhead
			this._propertyWatcherTimer = setTimeout(checkForChanges, 250);
		};

		// Start the change detection loop
		this._propertyWatcherTimer = setTimeout(checkForChanges, 250);
	}

	/** Get the schematic size. Multi-region sizes are the span of occupied cells. */
	public getDimensions(): BlockCoordinates {
		const clip = this.layerSourceBounds;
		if (clip)
			return clip.max.map((value, i) => Math.max(0, value - clip.min[i] + 1)) as BlockCoordinates;
		return this.getGridVolume(false).size;
	}

	private isMultiRegion(): boolean {
		return (this.schematicWrapper.get_region_names?.().length ?? 0) > 1;
	}

	private hasMultipleRegions(): boolean {
		this.refreshSchematicCaches();
		return (this.multipleRegions ??= this.isMultiRegion());
	}

	private getMultiRegionBounds() {
		this.refreshSchematicCaches();
		if (this.multiRegionBounds === undefined) {
			this.multiRegionBounds = this.hasMultipleRegions()
				? new SchematicBlocks(this.schematicWrapper).readBounds()
				: null;
		}
		return this.multiRegionBounds;
	}

	/** Full bounds in schematic coordinates, with an exclusive maximum. */
	public getFullRenderingBounds(): BlockBounds {
		if (this.layerSourceBounds) return { min: [0, 0, 0], max: this.getDimensions() };
		const { origin: min, size } = this.getGridVolume(false);
		return { min: [...min], max: [min[0] + size[0], min[1] + size[1], min[2] + size[2]] };
	}

	/** Set a viewer layer's source coordinates. The maximum is exclusive. */
	public setLayerSourceBounds({ min, max }: BlockBounds): void {
		if (!this.layerView) return;
		this.layerSourceBounds = {
			min: min.map(Math.ceil) as BlockCoordinates,
			max: max.map((value) => Math.ceil(value) - 1) as BlockCoordinates,
		};
		this.layerTightBounds = undefined;
		if (!this.renderingBounds.enabled) {
			this.renderingBounds.min.set(0, 0, 0);
			this.renderingBounds.max.set(...this.getDimensions());
		}
	}

	/** Effective mesh-space crop, including the fixed bounds of a viewer layer. */
	public getMeshRenderingBounds(): SchematicObject["renderingBounds"] {
		const bounds = this.renderingBounds;
		const clip = this.layerSourceBounds;
		if (!clip) return bounds;
		const min = new THREE.Vector3(...clip.min);
		const max = new THREE.Vector3(...clip.max).addScalar(1);
		if (bounds.enabled) {
			max.min(bounds.max.clone().add(min));
			min.max(bounds.min.clone().add(min));
		}
		return { min, max, enabled: true };
	}

	/** Convert a mesh-local position to the coordinates accepted by schematic edits. */
	public meshToSchematicPosition(position: THREE.Vector3): THREE.Vector3 {
		const clip = this.layerSourceBounds;
		return clip ? position.clone().sub(new THREE.Vector3(...clip.min)) : position;
	}

	private toSourceCell(position: THREE.Vector3 | number[]): BlockCoordinates | undefined {
		const point = Array.isArray(position) ? position : position.toArray();
		const cell: BlockCoordinates = [point[0] | 0, point[1] | 0, point[2] | 0];
		const clip = this.layerSourceBounds;
		if (!clip) return cell;
		cell[0] += clip.min[0];
		cell[1] += clip.min[1];
		cell[2] += clip.min[2];
		if (containsCell(clip, ...cell)) return cell;
	}

	private getGridVolume(cached = true): GridVolume {
		if (cached ? this.hasMultipleRegions() : this.isMultiRegion()) {
			const bounds = cached
				? this.getMultiRegionBounds()
				: new SchematicBlocks(this.schematicWrapper).readBounds();
			if (!bounds) return { origin: [0, 0, 0], size: [0, 0, 0], occupied: 0 };
			const { min: origin, max } = bounds;
			return {
				origin,
				size: [max[0] - origin[0] + 1, max[1] - origin[1] + 1, max[2] - origin[2] + 1],
				occupied: bounds.blockCount,
			};
		}
		const dimensions = this.schematicWrapper.get_dimensions();
		const min = this.schematicWrapper.get_tight_bounds_min?.();
		return {
			origin: min ? [min[0], min[1], min[2]] : [0, 0, 0],
			size: [dimensions[0], dimensions[1], dimensions[2]],
		};
	}

	private getVisibleGridVolume(): GridVolume {
		const { origin, size, occupied } = this.getGridVolume();
		const bounds = this.getMeshRenderingBounds();
		if (!bounds?.enabled) return { origin, size, occupied };
		const start = bounds.min.toArray();
		const end = bounds.max.toArray();
		const clippedOrigin = origin.map((value, i) =>
			Math.max(value, Math.ceil(start[i]))
		) as BlockCoordinates;
		const clippedSize = size.map((value, i) =>
			Math.max(0, Math.min(origin[i] + value, Math.ceil(end[i])) - clippedOrigin[i])
		) as BlockCoordinates;
		if (origin.every((value, i) => value === clippedOrigin[i] && size[i] === clippedSize[i]))
			return { origin, size, occupied };
		const cached = this.clippedGridVolume;
		if (
			cached &&
			clippedOrigin.every(
				(value, i) => value === cached.origin[i] && clippedSize[i] === cached.size[i]
			)
		)
			return cached;
		const cells = clippedSize[0] * clippedSize[1] * clippedSize[2];
		let clippedOccupied = occupied ?? cells;
		if (canMeshDenseVolume(clippedSize, clippedOccupied) && !canMeshDenseVolume(clippedSize, 0)) {
			clippedOccupied = 0;
			const blocks = new SchematicBlocks(this.schematicWrapper);
			const filter = { bounds };
			blocks.forEachBlock(
				(x, y, z) => {
					if (surfaceCellVisible(x, y, z, filter)) clippedOccupied++;
				},
				blocks,
				bounds
			);
		}
		return (this.clippedGridVolume = {
			origin: clippedOrigin,
			size: clippedSize,
			occupied: clippedOccupied,
		});
	}

	private shouldUseBatchedMeshing({ size, occupied }: GridVolume): boolean {
		return (
			size.some((side) => side <= 0) ||
			!canMeshDenseVolume(size, occupied ?? size[0] * size[1] * size[2])
		);
	}

	private invalidateSchematicData(): void {
		this.multiRegionBounds = undefined;
		this.clippedGridVolume = undefined;
		this.layerTightBounds = undefined;
		this.multipleRegions = undefined;
		this.blockEntitiesMap = null;
	}

	public get schematicRevision(): number {
		return (
			(SchematicObject.schematicRevisions.get(this.schematicWrapper) ?? 0) +
			nativeLoadRevision(this.schematicWrapper)
		);
	}

	public get hasOutdatedMeshes(): boolean {
		return (
			this.builtSchematicWrapper !== this.schematicWrapper ||
			this.builtSchematicRevision !== this.schematicRevision
		);
	}

	private refreshSchematicCaches(): void {
		const revision = this.schematicRevision;
		if (
			revision === this.cachedSchematicRevision &&
			this.cachedSchematicWrapper === this.schematicWrapper
		)
			return;
		this.cachedSchematicWrapper = this.schematicWrapper;
		this.cachedSchematicRevision = revision;
		this.invalidateSchematicData();
	}

	private markSchematicChanged(): void {
		const revision = (SchematicObject.schematicRevisions.get(this.schematicWrapper) ?? 0) + 1;
		SchematicObject.schematicRevisions.set(this.schematicWrapper, revision);
		this.refreshSchematicCaches();
		this.emit("schematicChanged");
	}

	/**
	 * Get tight dimensions (actual block content, not pre-allocated space)
	 * Returns [width, height, length] or [0, 0, 0] if no blocks exist
	 */
	public getTightDimensions(): [number, number, number] {
		if (this.layerSourceBounds) {
			const bounds = this.getMeshTightBounds();
			if (!bounds) return [0, 0, 0];
			return bounds.max.map((value, i) => value - bounds.min[i] + 1) as BlockCoordinates;
		}
		if (this.isMultiRegion()) return this.getGridVolume(false).size;
		const dimensions = this.schematicWrapper.get_tight_dimensions();
		return [dimensions[0], dimensions[1], dimensions[2]];
	}

	/**
	 * Get tight bounding box min coordinates [x, y, z]
	 * Returns null if no non-air blocks have been placed
	 */
	public getTightBoundsMin(): [number, number, number] | null {
		return this.getTightBounds()?.min ?? null;
	}

	/**
	 * Get tight bounding box max coordinates [x, y, z]
	 * Returns null if no non-air blocks have been placed
	 */
	public getTightBoundsMax(): [number, number, number] | null {
		return this.getTightBounds()?.max ?? null;
	}

	/** Inclusive occupied bounds, including changes made directly through the wrapper. */
	public getTightBounds(cached = false): BlockBounds | null {
		const bounds = this.getMeshTightBounds(cached);
		const clip = this.layerSourceBounds;
		if (!bounds || !clip) return bounds;
		return {
			min: bounds.min.map((value, i) => value - clip.min[i]) as BlockCoordinates,
			max: bounds.max.map((value, i) => value - clip.min[i]) as BlockCoordinates,
		};
	}

	/** Inclusive occupied bounds in the group's mesh coordinates. */
	public getMeshTightBounds(cached = false): BlockBounds | null {
		const clip = this.layerSourceBounds;
		if (clip) {
			this.refreshSchematicCaches();
			if (cached && this.layerTightBounds !== undefined) {
				const bounds = this.layerTightBounds;
				return bounds && { min: [...bounds.min], max: [...bounds.max] };
			}
			const bounds = new SchematicBlocks(this.schematicWrapper).readBounds({
				enabled: true,
				min: new THREE.Vector3(...clip.min),
				max: new THREE.Vector3(...clip.max).addScalar(1),
			});
			if (cached) this.layerTightBounds = bounds;
			return bounds && { min: [...bounds.min], max: [...bounds.max] };
		}
		if (cached ? this.hasMultipleRegions() : this.isMultiRegion()) {
			const bounds = cached
				? this.getMultiRegionBounds()
				: new SchematicBlocks(this.schematicWrapper).readBounds();
			return bounds && { min: [...bounds.min], max: [...bounds.max] };
		}
		const min = this.schematicWrapper.get_tight_bounds_min();
		const max = this.schematicWrapper.get_tight_bounds_max();
		return min && max ? { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] } : null;
	}

	/**
	 * Display detailed performance monitoring results
	 */
	private displayPerformanceResults(sessionData: any): void {
		if (!sessionData) {
			console.warn("displayPerformanceResults called with no data!");
			return;
		}

		// Debug log to check data presence

		// Aggregate metrics from chunk processing data
		let blockCount = 0;
		let meshCount = 0;
		if (sessionData.chunkProcessingData) {
			sessionData.chunkProcessingData.forEach((d: any) => {
				blockCount += d.blockCount || 0;
				meshCount += d.meshCount || 0;
			});
		}

		if (sessionData.breakdown && sessionData.breakdown.length > 0) {
			console.warn("Detailed Breakdown:");
			sessionData.breakdown.forEach((op: any) => {
				console.warn(
					`  - ${op.operationId}: ${op.duration !== undefined ? op.duration.toFixed(2) : "0.00"}ms`
				);
			});
		} else {
			console.warn("No breakdown data available.");
			if (sessionData.timingData) {
				console.log("Raw timing data:", JSON.stringify(sessionData.timingData));
			}
		}
	}

	private emitPropertyChanged(property: string, value: any) {
		this.schematicRenderer.invalidate?.();
		this.eventEmitter.emit("schematicPropertyChanged", {
			schematic: this,
			property,
			value,
		});
	}

	private updateTransform(): void {
		this.group.position.copy(this.position);
		this.group.rotation.copy(this.rotation);
		this.group.scale.copy(this.scale);
	}

	public syncTransformFromGroup() {
		this.position.copy(this.group.position);
		this.rotation.copy(this.group.rotation);
		this.scale.copy(this.group.scale);

		// Emit event
		this.emitPropertyChanged("transform", {
			position: this.position,
			rotation: this.rotation,
			scale: this.scale,
		});
	}

	private applyPropertiesToObjects(objects: THREE.Object3D[]) {
		this.materialStates ??= new WeakMap();
		this.materialCopies ??= new WeakMap();
		this.ownedMaterialCopies ??= new Set();
		// Shared registry materials are cloned once per schematic, never once per mesh.
		const own = (source: THREE.Material) => {
			if (!source.userData.registryShared) return source;
			let material = this.materialCopies.get(source);
			if (!material) {
				material = source.clone();
				carryAtlasSampling(source, material);
				material.userData.registryShared = false;
				material.userData.schematicOwned = true;
				this.materialCopies.set(source, material);
				this.ownedMaterialCopies.add(material);
			}
			return material;
		};
		for (const obj of objects) {
			obj.traverse((child) => {
				if (!(child instanceof THREE.Mesh)) return;
				child.castShadow = true;
				child.receiveShadow = true;
				child.frustumCulled = true;
				child.material = Array.isArray(child.material)
					? child.material.map(own)
					: own(child.material);
				for (const material of Array.isArray(child.material) ? child.material : [child.material])
					applySchematicOpacity(material, this.opacity, this.materialStates);
			});
		}
	}

	/**
	 * Export the schematic using the new modular export system
	 *
	 * @param options Export options including format, quality, and callbacks
	 * @returns Promise resolving to the export result
	 *
	 * @example
	 * // Basic GLB export (recommended)
	 * await schematic.export({ format: 'glb' });
	 *
	 * @example
	 * // Export with options
	 * await schematic.export({
	 *   format: 'gltf',
	 *   quality: 'high',
	 *   normalMode: 'flip',
	 *   filename: 'my_schematic',
	 *   onProgress: (p) => console.log(`${p.progress * 100}%: ${p.message}`)
	 * });
	 */
	/** Resolves once the initial mesh build has been added to the scene. */
	public whenMeshesReady(): Promise<void> {
		return this.meshesReady;
	}

	public async export(options: ExportOptions = {}): Promise<ExportResult> {
		// Wait for meshes to be ready
		await this.meshesReady;
		await this.editQueue;

		const exporter = new SchematicExporter();

		// Set up progress callback to use UI manager if available
		const originalProgress = options.onProgress;
		if (this.schematicRenderer.options.enableProgressBar && this.schematicRenderer.uiManager) {
			this.schematicRenderer.uiManager.showProgressBar(`Exporting ${this.name}`);

			exporter.on("exportProgress", (progress) => {
				this.schematicRenderer.uiManager?.updateProgress(progress.progress, progress.message);
				originalProgress?.(progress);
			});

			exporter.on("exportComplete", () => {
				setTimeout(() => {
					this.schematicRenderer.uiManager?.hideProgressBar();
				}, 1000);
			});

			exporter.on("exportError", () => {
				this.schematicRenderer.uiManager?.hideProgressBar();
			});
		}

		// Merge default options
		const exportOptions: ExportOptions = {
			filename: options.filename || `${this.name}_schematic`,
			format: options.format || "glb",
			quality: options.quality || "high",
			normalMode: options.normalMode || "double-sided", // Default to double-sided for max compatibility
			...options,
		};

		try {
			const result = await exporter.export(this.group, exportOptions);

			// Auto-download if no onComplete callback is provided
			if (!options.onComplete) {
				exporter.download(result);
				// Clean up URL after a delay
				setTimeout(() => exporter.revokeUrl(result), 5000);
			}

			console.log(`Successfully exported schematic "${this.name}" as ${result.filename}`);
			return result;
		} catch (error) {
			console.error("Error exporting schematic:", error);
			throw error;
		}
	}

	/**
	 * Export as GLB (binary GLTF) - recommended for most use cases
	 * @param filename Optional filename (without extension)
	 */
	public async exportAsGLB(filename?: string): Promise<ExportResult> {
		return this.export({
			format: "glb",
			filename: filename || this.name,
		});
	}

	/**
	 * Exports the schematic as a GLTF file
	 * @deprecated Use export() or exportAsGLB() instead for better normal handling
	 * @param options Export options
	 * @returns Promise that resolves when export is complete
	 */
	public async exportAsGLTF(
		options: {
			filename?: string;
			binary?: boolean;
			includeCustomExtensions?: boolean;
			maxTextureSize?: number;
			embedImages?: boolean;
			animations?: THREE.AnimationClip[];
		} = {}
	): Promise<void> {
		// Map old API to new export system
		const format: ExportFormat = options.binary ? "glb" : "gltf";

		await this.export({
			filename: options.filename || `${this.name}_schematic`,
			format,
			includeCustomExtensions: options.includeCustomExtensions,
			maxTextureSize: options.maxTextureSize,
			embedTextures: options.embedImages,
			animations: options.animations,
		});
	}

	private entityAssets?: SchematicEntities;
	private entityObjects: THREE.Object3D[] = [];
	private entityHitboxes?: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;

	public setEntitiesVisible(visible: boolean): void {
		for (const object of this.entityObjects) object.visible = visible;
		if (this.entityHitboxes) this.entityHitboxes.visible = visible;
	}

	public pickEntity(raycaster: THREE.Raycaster) {
		if (!this.group.visible || this.schematicRenderer.options.showEntities === false) return;
		return this.entityAssets?.picking.pick(this.entityObjects, raycaster);
	}

	public entityBounds(entity: PickedEntity) {
		return this.entityAssets?.picking.box(entity);
	}

	/** Toggle the helper without rebuilding terrain, entity models or their instance buffers. */
	public setEntityHitboxesVisible(visible: boolean): void {
		if (visible) {
			if (this.disposed || this.entityHitboxes) return;
			this.entityHitboxes = this.entityAssets?.hitboxes?.build();
			if (this.entityHitboxes) {
				this.entityHitboxes.visible = this.schematicRenderer.options.showEntities !== false;
				this.group.add(this.entityHitboxes);
			}
		} else if (this.entityHitboxes) {
			this.entityHitboxes.removeFromParent();
			this.entityHitboxes.geometry.dispose();
			this.entityHitboxes.material.dispose();
			this.entityHitboxes = undefined;
		}
	}

	/** Draw counts for the last entity build, when entity instancing ran. */
	public entityInstancingStats?: EntityInstancingStats;

	private async buildMeshes(): Promise<void> {
		if (!this.visible || this.disposed) {
			return;
		}

		const revision = this.schematicRevision;
		const wrapper = this.schematicWrapper;
		const { meshes, chunkMap, previewShown } = await this.withBuilder(async () => {
			if (this.disposed) return { meshes: [], chunkMap: new Map(), previewShown: false };
			const mode = this.schematicRenderer.options.meshBuildingMode || "incremental";
			const volume =
				mode === "gpu" || mode === "gpu-pull" ? this.getVisibleGridVolume() : undefined;
			const result = await this.buildSchematicMeshes(this, this.chunkDimensions, mode, { volume });
			this.applyPropertiesToObjects(result.meshes);
			return result;
		});
		this.chunkMeshes = chunkMap;

		// Add to group. GPU record meshes stage in time-boxed batches: each batch renders
		// once before the next adds, spreading the record-texture GPU uploads (the boss's
		// 2.4GB otherwise lands as one multi-second lump) and presenting progressively.
		const gpuMeshes = meshes.filter((m) => (m as any).userData?.gpuBuilt);
		const rest = meshes.filter((m) => !(m as any).userData?.gpuBuilt);
		rest.forEach((obj) => this.group.add(obj));
		this.meshes = meshes as THREE.Mesh[];
		if (gpuMeshes.length > 6) {
			let i = 0;
			while (i < gpuMeshes.length && !this.disposed) {
				const t0 = performance.now();
				this.group.add(gpuMeshes[i++]);
				while (i < gpuMeshes.length && performance.now() - t0 < 8) this.group.add(gpuMeshes[i++]);
				try {
					this.schematicRenderer.renderManager?.render();
				} catch {
					/* rendering is best-effort during staging */
				}
				if (i < gpuMeshes.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
			}
		} else {
			gpuMeshes.forEach((obj) => this.group.add(obj));
		}

		this.updateTransform(); // This will apply position, rotation, and scale to the group
		this.updateGroupVisibility();
		this.animatedSurfaces = this.meshes.filter((mesh) => mesh.userData.animatedSurface);
		if (!this.disposed) {
			try {
				const signMeshes = await this.worldMeshBuilder.buildSignMeshes(this, {
					beforeBake: async () => {
						if (!this.group.visible || meshes.length === 0) return;
						if (!previewShown) {
							this.schematicRenderer.eventEmitter?.emit("meshesPreview", { schematicId: this.id });
						}
						this.schematicRenderer.invalidate?.();
						await waitForFrame("preview");
					},
					isCancelled: () => this.disposed,
				});
				this.meshes.push(...(signMeshes as THREE.Mesh[]));
				if (!this.disposed) {
					this.applyPropertiesToObjects(signMeshes);
					for (const mesh of signMeshes) this.group.add(mesh);
				}
			} catch (error) {
				console.warn("[SchematicObject] sign build failed", error);
			}
		}
		if (!this.disposed && wrapper?.get_entities) {
			try {
				const records = wrapper.get_entities();
				if (records?.length) {
					this.entityAssets = new SchematicEntities({
						block: (state) => this.worldMeshBuilder.getBlockModel(state),
						texture: (path) => this.schematicRenderer.cubane.getAssetLoader().getTexture(path),
						item: (id) => this.schematicRenderer.cubane.getItemMesh(id),
					});
					const built = await this.entityAssets.build(
						records,
						this.getMeshRenderingBounds(),
						() => this.disposed
					);
					let entities: THREE.Object3D[] = built;
					if (this.schematicRenderer.options.instanceEntities !== false) {
						const instanced = instanceEntityMeshes(built, 2, this.entityAssets.picking);
						entities = instanced.objects;
						this.entityInstancingStats = instanced.stats;
					}
					this.applyPropertiesToObjects(entities);
					this.entityObjects = entities;
					this.setEntitiesVisible(this.schematicRenderer.options.showEntities !== false);
					for (const entity of entities) this.group.add(entity);
					if (this.schematicRenderer.options.showEntityHitboxes)
						this.setEntityHitboxesVisible(true);
				}
			} catch (error) {
				console.warn("[SchematicObject] entity build failed", error);
			}
		}
		if (this.disposed) {
			this.clearBuiltMeshes();
			return;
		}
		this.hasBuiltMeshes = true;
		this.builtSchematicRevision = revision;
		this.builtSchematicWrapper = wrapper;

		this.group.updateMatrixWorld(true);
		this.group.updateWorldMatrix(true, true);

		// Create initial visualizer for rendering bounds
		if (
			this.boundsHelperVisible ??
			this.sceneManager.schematicRenderer.options.showRenderingBoundsHelper
		) {
			this.createRenderingBoundsHelper();
		}

		this.sceneManager.schematicRenderer.options.callbacks?.onSchematicRendered?.(this.name);
		this.schematicRenderer.invalidate?.();
	}

	/** Workers and palette tables belong to a renderer, not a schematic. Keep
	 * different palettes from changing the worker's active template mid-build. */
	private async withBuilder<T>(operation: () => Promise<T>): Promise<T> {
		const builder = this.worldMeshBuilder;
		const prior = SchematicObject.builderQueues.get(builder) ?? Promise.resolve();
		const run = prior.then(operation);
		const barrier = run.then(
			() => {},
			() => {}
		);
		SchematicObject.builderQueues.set(builder, barrier);
		try {
			return await run;
		} finally {
			if (SchematicObject.builderQueues.get(builder) === barrier)
				SchematicObject.builderQueues.delete(builder);
		}
	}

	// Track chunk building progress
	private reportBuildProgress(
		message: string,
		progress: number,
		totalChunks?: number,
		completedChunks?: number
	) {
		this.schematicRenderer.eventEmitter?.emit("buildProgress", {
			schematicId: this.id,
			progress: Math.min(Math.max(progress, 0), 1),
			message,
		});
		if (this.schematicRenderer.options?.enableProgressBar && this.schematicRenderer.uiManager) {
			// Format detailed progress message if chunks are provided
			let progressMessage = message;
			if (totalChunks !== undefined && completedChunks !== undefined) {
				progressMessage = `${message} (${completedChunks}/${totalChunks} chunks)`;
			}

			// Show progress bar if not already visible
			if (!this.schematicRenderer.uiManager.isProgressBarVisible()) {
				this.schematicRenderer.uiManager.showProgressBar("Building Schematic");
			}

			// Update progress
			this.schematicRenderer.uiManager.updateProgress(progress, progressMessage);

			// Hide when complete
			if (progress >= 1) {
				this.schematicRenderer.uiManager.hideProgressBar();
			}
		}
	}

	public async buildSchematicMeshes(
		schematicObject: SchematicObject,
		chunkDimensions: any = {
			chunkWidth: 16,
			chunkHeight: 16,
			chunkLength: 16,
		},
		buildMode: MeshBuildingMode = this.schematicRenderer.options.meshBuildingMode || "incremental",
		prepared?: { volume?: GridVolume }
	): Promise<SchematicMeshBuild> {
		if (!prepared) schematicObject.invalidateSchematicData();
		// Start performance monitoring session
		const sessionId = performanceMonitor.startSession(this.id, buildMode);
		if (this.schematicRenderer.renderManager?.renderer) {
			performanceMonitor.setRenderer(this.schematicRenderer.renderManager.renderer);
		}

		performanceMonitor.startOperation(`schematic-build-${buildMode}`, {
			schematicId: this.id,
			schematicName: this.name,
			buildMode: buildMode,
			chunkDimensions: chunkDimensions,
		});
		performanceMonitor.takeMemorySnapshot(`schematic-build-${buildMode}-start`);

		// Track initial memory state
		const initialMemory = (performance as any).memory
			? (performance as any).memory.usedJSHeapSize
			: 0;

		try {
			let result;
			this.gpuBuilt = false;
			switch (buildMode) {
				case "immediate":
					result = await this.buildSchematicMeshesImmediate(schematicObject, chunkDimensions);
					result.meshes.push(...(await this.buildFluidSurface(schematicObject)));
					break;
				case "incremental":
					result = await this.buildSchematicMeshesIncremental(schematicObject, chunkDimensions);
					result.meshes.push(...(await this.buildFluidSurface(schematicObject)));
					break;
				case "instanced":
					result = await this.buildSchematicMeshesInstanced(schematicObject, true);
					break;
				case "batched":
					// New high-performance batch mode - merges all chunks into a few meshes
					result = await this.buildSchematicMeshesBatched(schematicObject, chunkDimensions, true);
					break;
				case "gpu":
				case "gpu-pull": {
					// WebGPU compute mesher (oracle-validated); falls back to batched on any failure.
					// gpu-pull renders directly from the 8B/tri record stream (no vertex readback).
					const volume = prepared?.volume ?? schematicObject.getVisibleGridVolume();
					if (this.shouldUseBatchedMeshing(volume)) {
						result = await this.buildSchematicMeshesBatched(schematicObject, chunkDimensions, true);
						break;
					}
					try {
						if (await this.getGpuMeshBuilder()) {
							result =
								buildMode === "gpu-pull"
									? await this.buildGpuPull(schematicObject, volume)
									: await this.buildGpu(schematicObject, volume);
							break;
						}
						console.warn("[BuildMode] WebGPU unavailable — falling back to batched");
					} catch (gpuErr) {
						this.gpuBuilt = false;
						console.warn("[BuildMode] GPU path failed, falling back to batched:", gpuErr);
					}
					result = await this.buildSchematicMeshesBatched(schematicObject, chunkDimensions, true);
					break;
				}
				default:
					throw new Error(
						`Invalid build mode: ${buildMode}. Use 'immediate', 'incremental', 'instanced', or 'batched'.`
					);
			}

			try {
				result.meshes.push(...(await this.buildTransparentSurfaces(schematicObject)));
			} catch (error) {
				// Keep the main mesh usable and discard incomplete caches before a retry.
				this.disposeSurfaceResources();
				console.warn("[SchematicObject] transparent surface build failed", error);
			}

			// Track final memory state and record detailed metrics
			const finalMemory = (performance as any).memory
				? (performance as any).memory.usedJSHeapSize
				: 0;
			const memoryDelta = finalMemory - initialMemory;
			// Record detailed chunk processing data
			performanceMonitor.recordChunkProcessing({
				chunkId: `${this.id}-complete`,
				chunkCoords: [0, 0, 0],
				processingTime:
					performance.now() - (performanceMonitor as any).getCurrentOperationStartTime?.() || 0,
				blockCount: result.meshes.length,
				meshCount: result.meshes.length,
				memoryUsed: memoryDelta,
				totalVertices: result.meshes.length * 100, // Estimate
				totalIndices: result.meshes.length * 150, // Estimate
				materialGroups: result.meshes.length,
				blockTypes: ["schematic-complete"], // Summary
				renderingPhases: [],
				blockTypeTimings: new Map(),
				geometryStats: {
					facesCulled: 0,
					facesGenerated: result.meshes.length,
					cullingEfficiency: 0,
					averageVerticesPerBlock: 100,
					textureAtlasUsage: [],
				},
				memoryBreakdown: {
					vertexBuffers: memoryDelta * 0.4,
					indexBuffers: memoryDelta * 0.3,
					materials: memoryDelta * 0.1,
					textures: memoryDelta * 0.1,
					other: memoryDelta * 0.1,
				},
			});

			performanceMonitor.takeMemorySnapshot(`schematic-build-${buildMode}-end`);

			// Ensure main operation is closed BEFORE ending session
			performanceMonitor.endOperation(`schematic-build-${buildMode}`);

			// End performance monitoring session and display results
			const sessionData = performanceMonitor.endSession(sessionId);
			if (sessionData) {
				// Gate the console breakdown behind an explicit debug flag — rebuilds
				// fire frequently (e.g. slicer scrubbing) and the table is noisy.
				if (this.schematicRenderer.options.debugOptions?.logBuildPerformance) {
					this.displayPerformanceResults(sessionData);
				}

				// Dispatch event for UI components to react
				if (typeof window !== "undefined") {
					window.dispatchEvent(
						new CustomEvent("schematicRenderComplete", {
							detail: sessionData,
						})
					);
				}
			}

			return result;
		} catch (error) {
			performanceMonitor.endOperation(`schematic-build-${buildMode}`); // Ensure closed on error too
			throw error;
		}
	}

	// TRUE lazy loading - minimal memory footprint

	public async buildSchematicMeshesImmediate(
		schematicObject: SchematicObject,
		chunkDimensions: any = {
			chunkWidth: 16,
			chunkHeight: 16,
			chunkLength: 16,
		}
	): Promise<{
		meshes: THREE.Object3D[];
		chunkMap: Map<string, THREE.Object3D[]>;
	}> {
		const overallStartTime = performance.now();
		const schematic = schematicObject.schematicWrapper;

		// STEP 1: Initialize pipeline
		this.reportBuildProgress("Initializing pipeline...", 0.05);

		const blocks = new SchematicBlocks(schematic);
		performanceMonitor.startOperation("Palette Precomputation");
		await this.worldMeshBuilder.precomputePaletteGeometries(blocks.palette, true);
		performanceMonitor.endOperation("Palette Precomputation");

		this.reportBuildProgress("Creating chunk iterator...", 0.1);

		performanceMonitor.startOperation("Chunk Iterator Creation");
		const meshBounds = schematicObject.getMeshRenderingBounds();
		const iterator = blocks.create_lazy_chunk_iterator(
			chunkDimensions.chunkWidth,
			chunkDimensions.chunkHeight,
			chunkDimensions.chunkLength,
			"bottom_up",
			0,
			0,
			0,
			meshBounds
		);
		performanceMonitor.endOperation("Chunk Iterator Creation");

		const totalChunks = iterator.total_chunks();

		if (totalChunks === 0) {
			iterator.free?.();
			this.reportBuildProgress("Schematic build complete (no chunks)", 1.0, 0, 0);
			return { meshes: [], chunkMap: new Map() };
		}

		const chunkMap: Map<string, THREE.Object3D[]> = new Map();
		const renderingBounds = meshBounds.enabled ? meshBounds : undefined;

		let processedChunkCount = 0;
		let totalMeshCount = 0;
		const progressUpdateInterval = Math.max(1, Math.floor(totalChunks / 20));

		this.reportBuildProgress("Processing chunks with minimal memory...", 0.15, totalChunks, 0);

		performanceMonitor.startOperation("Process All Chunks");

		// Parallel Processing Logic
		const CONCURRENCY_LIMIT = navigator.hardwareConcurrency || 4;
		const activePromises: Promise<void>[] = [];

		// Helper to dispatch a chunk task
		const processChunk = async (chunkData: any) => {
			const { chunk_x, chunk_y, chunk_z, blocks } = chunkData;

			// Bounds culling
			if (renderingBounds?.enabled) {
				const chunkMinX = chunk_x * chunkDimensions.chunkWidth;
				const chunkMinY = chunk_y * chunkDimensions.chunkHeight;
				const chunkMinZ = chunk_z * chunkDimensions.chunkLength;
				const chunkMaxX = chunkMinX + chunkDimensions.chunkWidth;
				const chunkMaxY = chunkMinY + chunkDimensions.chunkHeight;
				const chunkMaxZ = chunkMinZ + chunkDimensions.chunkLength;

				if (
					chunkMaxX < renderingBounds.min.x ||
					chunkMinX > renderingBounds.max.x ||
					chunkMaxY < renderingBounds.min.y ||
					chunkMinY > renderingBounds.max.y ||
					chunkMaxZ < renderingBounds.min.z ||
					chunkMinZ > renderingBounds.max.z
				) {
					processedChunkCount++;
					if (processedChunkCount % progressUpdateInterval === 0) {
						this.reportBuildProgress(
							"Processing chunks (bounds culled)...",
							0.15 + (processedChunkCount / totalChunks) * 0.8,
							totalChunks,
							processedChunkCount
						);
					}
					return;
				}
			}

			// Process chunk
			const chunkMeshes = await this.worldMeshBuilder.getChunkMesh(
				{
					blocks: blocks,
					chunk_x,
					chunk_y,
					chunk_z,
				},
				schematicObject,
				renderingBounds
			);

			processedChunkCount++;

			if (chunkMeshes && chunkMeshes.length > 0) {
				// Store chunk reference for management
				const chunkKey = `${chunk_x},${chunk_y},${chunk_z}`;
				chunkMap.set(chunkKey, chunkMeshes);

				// Apply properties and add to scene
				this.applyPropertiesToObjects(chunkMeshes);
				chunkMeshes.forEach((mesh) => {
					this.group.add(mesh);
				});
				// On-demand rendering: newly-added chunk geometry must trigger a draw.
				this.schematicRenderer.invalidate();

				totalMeshCount += chunkMeshes.length;
			}

			// Update progress occasionally
			if (processedChunkCount % progressUpdateInterval === 0) {
				this.reportBuildProgress(
					"Processing chunks...",
					0.15 + (processedChunkCount / totalChunks) * 0.8,
					totalChunks,
					processedChunkCount
				);
			}
		};

		// Iterate and dispatch tasks
		for (const chunkData of readChunks(iterator)) {
			// Wait if concurrency limit reached
			if (activePromises.length >= CONCURRENCY_LIMIT) {
				await Promise.race(activePromises);
			}

			// Start new task
			const promise = processChunk(chunkData).then(() => {
				// Remove self from active promises
				const idx = activePromises.indexOf(promise);
				if (idx > -1) activePromises.splice(idx, 1);
			});
			activePromises.push(promise);
		}

		// Wait for remaining tasks
		await Promise.all(activePromises);

		performanceMonitor.endOperation("Process All Chunks");

		this.reportBuildProgress("Finalizing scene...", 0.95, totalChunks, processedChunkCount);

		this.group.updateMatrixWorld(true);

		const totalTime = performance.now() - overallStartTime;

		// Return meshes from scene graph (not from accumulator!)
		const finalMeshes = Array.from(this.group.children);

		// Dispatch completion event
		if (typeof window !== "undefined") {
			window.dispatchEvent(
				new CustomEvent("schematicRenderComplete", {
					detail: {
						schematicId: this.id,
						schematicName: this.name,
						totalChunks: totalChunks,
						processedChunks: processedChunkCount,
						buildTimeMs: totalTime,
						meshCount: totalMeshCount,
						optimized: true,
						immediate: true,
						trueLazy: true, // Flag for true lazy loading
					},
				})
			);
		}

		// Log final stats
		const renderer = this.schematicRenderer.renderManager?.renderer;
		if (renderer && renderer.info) {
			console.log(
				`FINAL TRUE LAZY STATS - Draw Calls: ${renderer.info.render.calls}, Tris: ${renderer.info.render.triangles}`
			);
			console.log(
				`Memory - Geometries: ${renderer.info.memory.geometries}, Textures: ${renderer.info.memory.textures}`
			);
		}

		const paletteStats = this.worldMeshBuilder.getPaletteStats();
		console.log(
			`Palette Cache - ${paletteStats.paletteSize} block types, ${(
				paletteStats.memoryEstimate /
				1024 /
				1024
			).toFixed(1)}MB`
		);

		this.reportBuildProgress("TRUE lazy build complete", 1.0, totalChunks, processedChunkCount);

		setTimeout(() => {
			if (this.schematicRenderer.uiManager) {
				this.schematicRenderer.uiManager.hideProgressBar();
			}
		}, 500);

		return { meshes: finalMeshes, chunkMap };
	}

	/**
	 * Build, for every chunk, a flat list of its neighbours' boundary blocks so the
	 * mesher can cull faces that sit on a chunk seam. Runs in a single pass over all
	 * blocks (extract each chunk's 6 boundary planes) plus a cheap assembly pass, so
	 * cost is linear in block count — and it reduces output geometry, which usually
	 * makes large schematics render faster overall.
	 *
	 * Coordinates are world-space; a chunk (cx,cy,cz) spans [cx*W .. cx*W+W-1] etc.
	 * Returns a map of "cx,cy,cz" -> Int32Array of [x, y, z, paletteIndex, …].
	 */
	private computeChunkAprons(
		allChunks: Array<{ chunk_x: number; chunk_y: number; chunk_z: number; blocks: any }>,
		dims: { chunkWidth: number; chunkHeight: number; chunkLength: number }
	): Map<string, Int32Array> {
		const W = dims.chunkWidth;
		const H = dims.chunkHeight;
		const L = dims.chunkLength;
		const key = (cx: number, cy: number, cz: number) => `${cx},${cy},${cz}`;

		const forEachBlock = (
			blocks: any,
			cb: (x: number, y: number, z: number, idx: number) => void
		) => {
			if (blocks instanceof Int32Array) {
				for (let i = 0; i < blocks.length; i += 4) {
					cb(blocks[i], blocks[i + 1], blocks[i + 2], blocks[i + 3]);
				}
			} else if (Array.isArray(blocks)) {
				for (const b of blocks) cb(b[0], b[1], b[2], b[3]);
			}
		};

		type Faces = {
			negX: number[];
			posX: number[];
			negY: number[];
			posY: number[];
			negZ: number[];
			posZ: number[];
		};

		// Pass 1: extract each chunk's six boundary planes.
		const facesByKey = new Map<string, Faces>();
		for (const c of allChunks) {
			const planeNegX = c.chunk_x * W;
			const planePosX = c.chunk_x * W + W - 1;
			const planeNegY = c.chunk_y * H;
			const planePosY = c.chunk_y * H + H - 1;
			const planeNegZ = c.chunk_z * L;
			const planePosZ = c.chunk_z * L + L - 1;
			const f: Faces = { negX: [], posX: [], negY: [], posY: [], negZ: [], posZ: [] };
			forEachBlock(c.blocks, (x, y, z, idx) => {
				if (x === planeNegX) f.negX.push(x, y, z, idx);
				if (x === planePosX) f.posX.push(x, y, z, idx);
				if (y === planeNegY) f.negY.push(x, y, z, idx);
				if (y === planePosY) f.posY.push(x, y, z, idx);
				if (z === planeNegZ) f.negZ.push(x, y, z, idx);
				if (z === planePosZ) f.posZ.push(x, y, z, idx);
			});
			facesByKey.set(key(c.chunk_x, c.chunk_y, c.chunk_z), f);
		}

		// Pass 2: each chunk's apron is the union of its neighbours' facing planes.
		const aprons = new Map<string, Int32Array>();
		for (const c of allChunks) {
			const cx = c.chunk_x;
			const cy = c.chunk_y;
			const cz = c.chunk_z;
			const parts: number[][] = [];
			const add = (k: string, pick: (f: Faces) => number[]) => {
				const f = facesByKey.get(k);
				if (f) parts.push(pick(f));
			};
			add(key(cx + 1, cy, cz), (f) => f.negX);
			add(key(cx - 1, cy, cz), (f) => f.posX);
			add(key(cx, cy + 1, cz), (f) => f.negY);
			add(key(cx, cy - 1, cz), (f) => f.posY);
			add(key(cx, cy, cz + 1), (f) => f.negZ);
			add(key(cx, cy, cz - 1), (f) => f.posZ);

			let total = 0;
			for (const p of parts) total += p.length;
			if (total === 0) continue;

			const apron = new Int32Array(total);
			let offset = 0;
			for (const p of parts) {
				apron.set(p, offset);
				offset += p.length;
			}
			aprons.set(key(cx, cy, cz), apron);
		}

		return aprons;
	}

	// Also fix the incremental version
	public async buildSchematicMeshesIncremental(
		schematicObject: SchematicObject,
		chunkDimensions: any = {
			chunkWidth: 16,
			chunkHeight: 16,
			chunkLength: 16,
		}
	): Promise<{
		meshes: THREE.Object3D[];
		chunkMap: Map<string, THREE.Object3D[]>;
	}> {
		const overallStartTime = performance.now();
		const renderer = this.schematicRenderer.renderManager?.renderer;
		const schematic = schematicObject.schematicWrapper;

		// Initialize pipeline
		const blocks = new SchematicBlocks(schematic);
		await this.worldMeshBuilder.precomputePaletteGeometries(blocks.palette, true);

		// CRITICAL: Wait for JSZip's async postMessage queue to drain
		// JSZip uses setImmediate (via postMessage) which continues after await returns
		await new Promise((resolve) => setTimeout(resolve, 100));

		const meshBounds = schematicObject.getMeshRenderingBounds();
		const iterator = blocks.create_lazy_chunk_iterator(
			chunkDimensions.chunkWidth,
			chunkDimensions.chunkHeight,
			chunkDimensions.chunkLength,
			"bottom_up",
			0,
			0,
			0,
			meshBounds
		);

		const totalChunks = iterator.total_chunks();

		if (totalChunks === 0) {
			iterator.free?.();
			this.reportBuildProgress("Schematic build complete (no chunks)", 1.0, 0, 0);
			return { meshes: [], chunkMap: new Map() };
		}

		const chunkMap: Map<string, THREE.Object3D[]> = new Map();
		let totalMeshCount = 0;

		this.reportBuildProgress("Processing optimized chunks...", 0, totalChunks, 0);

		const renderingBounds = meshBounds.enabled ? meshBounds : undefined;

		let processedChunkCount = 0;

		performanceMonitor.startOperation("schematic-build-incremental");
		performanceMonitor.startOperation("Process All Chunks");

		return new Promise(async (resolvePromise, rejectPromise) => {
			try {
				// PERFORMANCE FIX: Batch all worker calls to avoid per-await event loop overhead
				// Collect all chunk data first
				const allChunks: Array<{ chunk_x: number; chunk_y: number; chunk_z: number; blocks: any }> =
					[];

				for (const chunkData of readChunks(iterator)) {
					const { chunk_x, chunk_y, chunk_z, blocks } = chunkData;

					// Bounds culling
					if (renderingBounds?.enabled) {
						const chunkMinX = chunk_x * chunkDimensions.chunkWidth;
						const chunkMinY = chunk_y * chunkDimensions.chunkHeight;
						const chunkMinZ = chunk_z * chunkDimensions.chunkLength;
						const chunkMaxX = chunkMinX + chunkDimensions.chunkWidth;
						const chunkMaxY = chunkMinY + chunkDimensions.chunkHeight;
						const chunkMaxZ = chunkMinZ + chunkDimensions.chunkLength;

						if (
							chunkMaxX < renderingBounds.min.x ||
							chunkMinX > renderingBounds.max.x ||
							chunkMaxY < renderingBounds.min.y ||
							chunkMinY > renderingBounds.max.y ||
							chunkMaxZ < renderingBounds.min.z ||
							chunkMinZ > renderingBounds.max.z
						) {
							continue; // Skip culled chunks
						}
					}

					allChunks.push({ chunk_x, chunk_y, chunk_z, blocks });
				}

				// Build a 1-voxel "apron" of each chunk's neighbours so faces on chunk
				// seams cull against the adjacent chunk (otherwise internal faces — most
				// visibly water — show along every boundary).
				const chunkAprons = this.computeChunkAprons(allChunks, chunkDimensions);

				// Process in batches to avoid overwhelming the worker pool
				const BATCH_SIZE = 8; // Match worker count
				const totalChunksToProcess = allChunks.length;

				for (let batchStart = 0; batchStart < totalChunksToProcess; batchStart += BATCH_SIZE) {
					const batchEnd = Math.min(batchStart + BATCH_SIZE, totalChunksToProcess);
					const batch = allChunks.slice(batchStart, batchEnd);

					// Send all chunks in this batch to workers simultaneously
					const batchPromises = batch.map(({ chunk_x, chunk_y, chunk_z, blocks }) =>
						this.worldMeshBuilder
							.getChunkMesh(
								{
									blocks,
									chunk_x,
									chunk_y,
									chunk_z,
									apronBlocks: chunkAprons.get(`${chunk_x},${chunk_y},${chunk_z}`),
								},
								schematicObject,
								renderingBounds
							)
							.then((meshes) => ({ chunk_x, chunk_y, chunk_z, meshes }))
					);

					// Await entire batch at once - single yield point!
					const batchResults = await Promise.all(batchPromises);

					// Add all batch results to scene
					for (const { chunk_x, chunk_y, chunk_z, meshes } of batchResults) {
						processedChunkCount++;

						if (meshes && meshes.length > 0) {
							const chunkKey = `${chunk_x},${chunk_y},${chunk_z}`;
							chunkMap.set(chunkKey, meshes);

							this.applyPropertiesToObjects(meshes);
							meshes.forEach((mesh) => this.group.add(mesh));
							totalMeshCount += meshes.length;
							// On-demand rendering: trigger a draw for the new chunks.
							this.schematicRenderer.invalidate();
						}
					}

					// Log progress every batch
					console.log(
						`[SceneAdd] batch=${Math.floor(batchStart / BATCH_SIZE) + 1} processed=${processedChunkCount}/${totalChunksToProcess} children=${this.group.children.length}`
					);

					this.reportBuildProgress(
						"Processing chunks...",
						processedChunkCount / totalChunksToProcess,
						totalChunksToProcess,
						processedChunkCount
					);
				}

				// Final render
				if (this.schematicRenderer.renderManager && renderer) {
					const renderStartTime = performance.now();
					this.schematicRenderer.renderManager.render();
					const renderTime = performance.now() - renderStartTime;
					console.log(
						`[RenderTiming] FINAL meshes=${this.group.children.length} renderMs=${renderTime.toFixed(0)}`
					);
				}

				// Complete
				performanceMonitor.endOperation("Process All Chunks");
				this.group.updateMatrixWorld(true);

				const finalMeshes = Array.from(this.group.children);

				if (typeof window !== "undefined") {
					window.dispatchEvent(
						new CustomEvent("schematicRenderComplete", {
							detail: {
								schematicId: this.id,
								schematicName: this.name,
								totalChunks: totalChunks,
								processedChunks: processedChunkCount,
								buildTimeMs: performance.now() - overallStartTime,
								meshCount: totalMeshCount,
								optimized: true,
								incremental: true,
								batchedWorkers: true,
							},
						})
					);
				}

				this.reportBuildProgress("Build complete", 1.0, totalChunks, processedChunkCount);
				performanceMonitor.endOperation("schematic-build-incremental");

				setTimeout(() => {
					if (this.schematicRenderer.uiManager) {
						this.schematicRenderer.uiManager.hideProgressBar();
					}
				}, 800);

				resolvePromise({ meshes: finalMeshes, chunkMap });
			} catch (error) {
				performanceMonitor.endOperation("Process All Chunks");
				performanceMonitor.endOperation("schematic-build-incremental");
				console.error(`[SchematicObject] Error during batched processing:`, error);
				rejectPromise(error);
			}
		});
	}

	/**
	/**
	 * Clip a list of chunks against renderingBounds before they're handed to
	 * the batched worker. `processChunksBatched` doesn't accept bounds, so we
	 * cull whole chunks that fall outside the slice and rewrite the block
	 * Int32Arrays of chunks that overlap.
	 */
	private applyBoundsToChunks(
		chunks: Array<{ blocks: Int32Array; chunk_x: number; chunk_y: number; chunk_z: number }>,
		bounds: { min: THREE.Vector3; max: THREE.Vector3 },
		chunkDimensions: { chunkWidth: number; chunkHeight: number; chunkLength: number }
	): Array<{ blocks: Int32Array; chunk_x: number; chunk_y: number; chunk_z: number }> {
		const out: Array<{ blocks: Int32Array; chunk_x: number; chunk_y: number; chunk_z: number }> =
			[];
		const minX = bounds.min.x;
		const minY = bounds.min.y;
		const minZ = bounds.min.z;
		const maxX = bounds.max.x;
		const maxY = bounds.max.y;
		const maxZ = bounds.max.z;

		for (const c of chunks) {
			const chunkMinX = c.chunk_x * chunkDimensions.chunkWidth;
			const chunkMinY = c.chunk_y * chunkDimensions.chunkHeight;
			const chunkMinZ = c.chunk_z * chunkDimensions.chunkLength;
			const chunkMaxX = chunkMinX + chunkDimensions.chunkWidth;
			const chunkMaxY = chunkMinY + chunkDimensions.chunkHeight;
			const chunkMaxZ = chunkMinZ + chunkDimensions.chunkLength;

			// Whole chunk outside bounds — drop it.
			if (
				chunkMaxX <= minX ||
				chunkMinX >= maxX ||
				chunkMaxY <= minY ||
				chunkMinY >= maxY ||
				chunkMaxZ <= minZ ||
				chunkMinZ >= maxZ
			) {
				continue;
			}

			// Whole chunk inside bounds — keep as-is, no per-block filter.
			if (
				chunkMinX >= minX &&
				chunkMaxX <= maxX &&
				chunkMinY >= minY &&
				chunkMaxY <= maxY &&
				chunkMinZ >= minZ &&
				chunkMaxZ <= maxZ
			) {
				out.push(c);
				continue;
			}

			// Partial overlap — filter the block list.
			const blocks = c.blocks;
			const filtered: number[] = [];
			for (let i = 0; i < blocks.length; i += 4) {
				const x = blocks[i];
				const y = blocks[i + 1];
				const z = blocks[i + 2];
				if (x >= minX && x < maxX && y >= minY && y < maxY && z >= minZ && z < maxZ) {
					filtered.push(x, y, z, blocks[i + 3]);
				}
			}
			if (filtered.length > 0) {
				out.push({
					blocks: new Int32Array(filtered),
					chunk_x: c.chunk_x,
					chunk_y: c.chunk_y,
					chunk_z: c.chunk_z,
				});
			}
		}
		return out;
	}

	/**
	 * High-performance batched build mode
	 *
	 * Processes all chunks through a single worker that accumulates geometry,
	 * then returns just a few merged meshes (one per category: solid, transparent, etc.)
	 *
	 * Benefits:
	 * - Creates only 2-3 THREE.Mesh objects instead of hundreds
	 * - Drastically reduces main thread work
	 * - Best for large schematics where mesh count is the bottleneck
	 */
	private _gpuMeshBuilder: any = null;

	private async getGpuMeshBuilder(): Promise<any> {
		if (this._gpuMeshBuilder) {
			return this._gpuMeshBuilder.available || (await this._gpuMeshBuilder.init())
				? this._gpuMeshBuilder
				: null;
		}
		const { GpuMeshBuilder } = await import("../meshing/GpuMeshBuilder");
		this._gpuMeshBuilder = new GpuMeshBuilder();
		return (await this._gpuMeshBuilder.init()) ? this._gpuMeshBuilder : null;
	}

	/**
	 * GPU compute build: extract the full block grid once, upload with the palette
	 * templates, two-pass compute (count -> exact alloc -> emit), read back per-category
	 * BufferGeometries. Hash-compatible with the batched path's oracle bookkeeping.
	 */
	public async buildSchematicMeshesGpu(
		schematicObject: SchematicObject
	): Promise<{ meshes: any[]; chunkMap: Map<string, any[]> }> {
		schematicObject.invalidateSchematicData();
		return this.buildGpu(schematicObject, schematicObject.getVisibleGridVolume());
	}

	private async buildGpu(
		schematicObject: SchematicObject,
		volume: GridVolume
	): Promise<{ meshes: any[]; chunkMap: Map<string, any[]> }> {
		if (this.shouldUseBatchedMeshing(volume)) {
			this.gpuBuilt = false;
			return this.buildSchematicMeshesBatched(schematicObject, this.chunkDimensions, true);
		}
		const t0 = performance.now();
		const schematic = schematicObject.schematicWrapper;
		const {
			origin,
			size: [sx, sy, sz],
		} = volume;

		// STEP 1 (same as other modes): palette precompute populates paletteCache
		const blocks = new SchematicBlocks(schematic);
		await this.worldMeshBuilder.precomputePaletteGeometries(blocks.palette, true);

		const { grid, indexOffset } = extractVisibleGrid(
			blocks,
			blocks.palette,
			sx,
			sy,
			sz,
			{ bounds: schematicObject.getMeshRenderingBounds(), hiddenCells: this.hiddenCells },
			origin
		);
		this.gpuBuilt = true;

		const tGrid = performance.now() - t0;

		const wmb: any = this.worldMeshBuilder;
		const paletteData = wmb.paletteCache?.paletteGeometryData;
		if (!paletteData || !Array.isArray(paletteData)) {
			this.gpuBuilt = false;
			console.warn(
				"[GpuBuild] paletteGeometryData unavailable (stale cache path) — falling back to batched"
			);
			return await this.buildSchematicMeshesBatched(
				schematicObject,
				{
					chunkWidth: 16,
					chunkHeight: 16,
					chunkLength: 16,
				},
				true
			);
		}
		const materials = wmb.paletteCache?.globalMaterials || [];
		const builder = await this.getGpuMeshBuilder();
		const remapped = indexOffset
			? paletteData.map((p: any) => ({ ...p, index: p.index + indexOffset }))
			: paletteData;
		const meshes = await builder.buildMeshes(grid, sx, sy, sz, remapped, () => materials);
		for (const m of meshes) {
			m.position.set(...origin);
			this.applyPropertiesToObjects([m]);
			// static meshes: freeze matrix updates (parent transforms still move them)
			m.matrixAutoUpdate = false;
			m.updateMatrix();
		}
		meshes.push(...(await this.buildFluidSurface(schematicObject)));
		this.schematicRenderer.invalidate?.();
		console.log(
			`[GpuBuild] grid ${tGrid.toFixed(0)}ms + compute total ${(performance.now() - t0).toFixed(0)}ms, ${meshes.length} meshes`
		);
		return { meshes, chunkMap: new Map() };
	}

	/**
	 * GPU-pull build: same grid extraction as the GPU path, but emits the 8B/triangle
	 * record stream and renders it directly via WebGL2 vertex pulling (gl_VertexID) —
	 * zero vertex-data readback. ~10x less data than the vertex path.
	 */

	public async buildSchematicMeshesGpuPull(
		schematicObject: SchematicObject
	): Promise<{ meshes: any[]; chunkMap: Map<string, any[]> }> {
		schematicObject.invalidateSchematicData();
		return this.buildGpuPull(schematicObject, schematicObject.getVisibleGridVolume());
	}

	private async buildGpuPull(
		schematicObject: SchematicObject,
		volume: GridVolume
	): Promise<SchematicMeshBuild> {
		if (this.shouldUseBatchedMeshing(volume)) {
			this.gpuBuilt = false;
			return this.buildSchematicMeshesBatched(schematicObject, this.chunkDimensions, true);
		}
		// reuse the GPU path's extraction up to the build, then swap the builder call
		this.reportBuildProgress("Reading blocks...", 0.1);
		const gpuResult = await this.extractGpuGrid(schematicObject, volume, true);
		const { builder, paletteData, materials, grid, sx, sy, sz, origin } = gpuResult;
		const { withoutFluidGeometry } = await import("../meshing/FluidGeometry");
		let entityCells = gpuResult.entityCells;
		this.reportBuildProgress("Meshing on the GPU...", 0.4);
		const { meshes } = await builder.buildRecordMeshes(
			grid,
			sx,
			sy,
			sz,
			withoutFluidGeometry(paletteData),
			() => materials
		);
		for (const mesh of meshes) {
			mesh.position.set(...origin);
			mesh.updateMatrix();
		}
		// A first build shows the terrain while fluids, entities and surfaces follow.
		const previewShown = !this.hasBuiltMeshes && meshes.length > 0;
		if (previewShown) {
			this.applyPropertiesToObjects(meshes);
			this.group.add(...meshes);
			this.schematicRenderer.eventEmitter?.emit("meshesPreview", { schematicId: this.id });
			this.schematicRenderer.invalidate?.();
		}
		this.reportBuildProgress("Building fluids and entities...", 0.8);
		meshes.push(...(await this.buildFluidSurface(schematicObject)));
		// ===== entity fallback — astra-written bake normalization (no runtime matrices) =====
		// 1) bake every GLTF part's transform into cloned geometry
		// 2) normalize the combined bbox to the cell (x/z centered at 0.5, y from 0)
		// 3) instance = T(pos)·T(.5)·RY·T(-.5) with DIRECT matrix coefficients
		// 4) doubles: base/lid pre-stretched 30/14 at bake; latch unchanged (normalization centers it)
		// 5) liquid materials: atlas sub-rect stays (frame 0); manual strip clamp
		//    only for non-atlas materials
		if (entityCells.length > 0) {
			const cubane = (this.worldMeshBuilder as any).cubane;
			const al = cubane.getAssetLoader?.() ?? cubane.assetLoader;
			const isChest2 = (b: string) =>
				/^minecraft:(?:(?:trapped_|ender_)?chest|(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?copper_chest)(\[|;|$)/.test(
					b
				);
			// CHESTS: per-cell template system (ChestModels.ts, approved design) —
			// each cell renders its own (facing,type) half; no pairing/midpoint path
			const chestSynth: Array<{
				state: unknown;
				chest: true;
				positions: Array<{ x: number; y: number; z: number }>;
			}> = [];
			const special = new Map<string, typeof entityCells>();
			for (const c of entityCells) {
				if (!isChest2(c.block)) {
					const cells = special.get(c.block);
					if (cells) cells.push(c);
					else special.set(c.block, [c]);
					continue;
				}
				// c.block is already the FULL state (extractGpuGrid enriches entityCells
				// with properties) — use it verbatim; rebuild-from-props raced the wrapper
				chestSynth.push({ state: c.block, chest: true, positions: [{ x: c.x, y: c.y, z: c.z }] });
			}
			if (chestSynth.length > 0) {
				try {
					const { buildChestInstancedMeshes } = await import("../meshing/ChestModels");
					const { meshes: chestMeshes } = await buildChestInstancedMeshes(
						chestSynth,
						al,
						sx,
						sy,
						sz
					);
					for (const cm of chestMeshes) {
						cm.userData.gpuBuilt = false;
						meshes.push(cm as any);
					}
					console.log(
						`[ChestModels] ${chestSynth.length} chest cells -> ${chestMeshes.length} instanced meshes`
					);
				} catch (e) {
					console.warn("[ChestModels] chest render failed:", e);
				}
			}
			// These templates already carry block-local transforms. Preserve their poses
			// and per-element materials instead of recentering or applying facing twice.
			const ownedSpecialMaterials = new Map<THREE.Material, THREE.Material>();
			const ownSpecialMaterial = (source: THREE.Material): THREE.Material => {
				let material = ownedSpecialMaterials.get(source);
				if (!material) {
					material = source.clone();
					carryAtlasSampling(source, material);
					material.userData.schematicOwned = true;
					ownedSpecialMaterials.set(source, material);
				}
				return material;
			};
			const placements: Array<{ parts: THREE.Mesh[]; cells: typeof entityCells }> = [];
			for (const [state, cells] of special) {
				const proto = await this.worldMeshBuilder.getBlockModel(state);
				if (!proto) continue;
				const parts = bakeStaticModelParts(proto).filter((part) => {
					const materialList = Array.isArray(part.material) ? part.material : [part.material];
					if (materialList.some((m: THREE.Material) => m.userData.isWater)) {
						part.geometry.dispose();
						return false;
					}
					part.geometry.applyMatrix4(proto.matrix);
					return true;
				});
				placements.push({ parts, cells });
			}
			// Opacity changes and teardown belong to this schematic. Texture maps
			// remain shared with the resource loader, while materials are owned here.
			meshes.push(...placeStaticModelParts(placements, ownSpecialMaterial));
		}
		this.schematicRenderer.invalidate?.();
		return { meshes, chunkMap: new Map(), previewShown };
	}

	/** Dispose cached surface resources even when clipping left no attached meshes. */
	public disposeSurfaceResources(): void {
		for (const material of this.surfaceMaterials.values()) material.dispose();
		this.endPortalMaterial?.dispose();
		this.endPortalMaterial = undefined;
		this.surfaceMaterials.clear();
		this.surfaceTemplates.clear();
		this.animatedSurfaces = [];
		this.surfaceIndex = new SurfaceIndex();
	}

	private async prepareSurfaceStates(states: Iterable<string>): Promise<void> {
		const cubane = this.schematicRenderer.cubane;
		const loader = cubane.getAssetLoader();
		for (const state of new Set(states)) {
			if (endSurfaceKind(state)) {
				if (!this.endPortalMaterial) {
					const modernPortal = "entity/end_portal/end_portal";
					const portalPath = (await loader.getResourceBlob?.(`textures/${modernPortal}.png`))
						? modernPortal
						: "entity/end_portal";
					const [sky, portal] = await Promise.all([
						loader.getTexture("environment/end_sky"),
						loader.getTexture(portalPath),
					]);
					this.endPortalMaterial = makeEndPortalMaterial(sky, portal, this.surfaceClip);
				}
				continue;
			}
			if (!isSurfaceBlock(state) || this.surfaceTemplates.has(state)) continue;
			const root = await cubane.getBlockMesh(state, "plains", true);
			if (!root) continue;
			const parts = this.worldMeshBuilder.extractAllMeshData(root);
			const faces = surfaceFaces(parts);
			parts.forEach(({ geometry }) => geometry.dispose());
			this.surfaceTemplates.set(state, faces);
			for (const face of faces) {
				if (!face.texture || this.surfaceMaterials.has(face.texture)) continue;
				const source = await loader.getMaterial(face.texture, { useAtlas: false });
				const map = (source as THREE.MeshStandardMaterial).map;
				if (map)
					this.surfaceMaterials.set(
						face.texture,
						makeGlassMaterial(
							map,
							isGlass(state) && !face.texture.endsWith("_top"),
							this.surfaceClip,
							source
						)
					);
			}
		}
	}

	private async buildSurfaceSections(keys: Iterable<string>): Promise<THREE.Mesh[]> {
		const meshes: THREE.Mesh[] = [];
		let deadline = performance.now() + 8;
		for (const key of keys) {
			const cells = this.surfaceIndex.sections.get(key);
			const water = this.surfaceWater?.sections.get(key);
			if (!cells && !water) continue;
			const built = buildGlassMeshes(
				this.surfaceIndex.getBlock,
				cells ?? [],
				this.surfaceTemplates,
				this.surfaceMaterials,
				water && {
					material: this.surfaceWater!.material,
					clip: this.surfaceClip,
					batch: water,
				}
			);
			if (this.endPortalMaterial && cells) {
				const end = buildEndPortalMesh(
					cells.values(),
					this.endPortalMaterial,
					!!this.schematicRenderer.options.enableAnimatedTextures
				);
				if (end) built.push(end);
			}
			for (const mesh of built) mesh.userData.surfaceSection = key;
			meshes.push(...built);
			if (performance.now() >= deadline) {
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				deadline = performance.now() + 8;
			}
		}
		return meshes;
	}

	private async buildTransparentSurfaces(schematicObject: SchematicObject): Promise<THREE.Mesh[]> {
		this.disposeSurfaceResources();
		const blocks = new SchematicBlocks(schematicObject.schematicWrapper);
		this.surfaceIndex = await readSurfaceIndex(blocks, fluidPaletteStates(blocks.palette), {
			bounds: schematicObject.getMeshRenderingBounds(),
			hiddenCells: this.hiddenCells,
		});
		const used = new Set<string>();
		for (const section of this.surfaceIndex.sections.values())
			for (const cell of section.values()) used.add(cell.state);
		await this.prepareSurfaceStates(used);
		return this.buildSurfaceSections(
			new Set([...this.surfaceIndex.sections.keys(), ...(this.surfaceWater?.sections.keys() ?? [])])
		);
	}

	private async refreshSurfaceCells(positions: THREE.Vector3[]): Promise<void> {
		const states: string[] = [];
		const readState = this.createBlockStateReader();
		const filter = { bounds: this.getMeshRenderingBounds(), hiddenCells: this.hiddenCells };
		for (const { x, y, z } of positions) {
			const state = surfaceCellVisible(x, y, z, filter) ? readState(x, y, z) || "" : "";
			this.surfaceIndex.set(x, y, z, state);
			states.push(state);
		}
		await this.prepareSurfaceStates(states);
		const sections = affectedSurfaceSections(positions);
		const replacements = await this.buildSurfaceSections(sections);
		this.meshes = this.meshes.filter((mesh) => {
			if (!mesh.userData.surfaceMesh || !sections.has(mesh.userData.surfaceSection)) return true;
			this.group.remove(mesh);
			mesh.geometry.dispose(); // Cached materials are shared by unaffected sections.
			return false;
		});
		this.applyPropertiesToObjects(replacements);
		for (const mesh of replacements) this.group.add(mesh);
		this.meshes.push(...replacements);
		if (await this.touchesFluid(positions)) await this.refreshFluidSurface();
		this.animatedSurfaces = this.meshes.filter((mesh) => mesh.userData.animatedSurface);
		this.group.updateMatrixWorld(true);
		this.schematicRenderer.invalidate();
	}

	private isSurfaceOnlyState(state: string): boolean {
		return (
			!state || isAirBlock(state) || (isSurfaceBlock(state) && !state.includes("waterlogged=true"))
		);
	}

	private async touchesFluid(positions: readonly THREE.Vector3[]): Promise<boolean> {
		const { hasFluid } = await import("../meshing/WaterMesher");
		if (!this.surfaceWater && !this.meshes.some((mesh) => mesh.userData.fluidMesh)) return false;
		const readState = this.createBlockStateReader();
		for (const { x, y, z } of positions)
			for (let dy = -1; dy <= 1; dy++)
				for (let dz = -1; dz <= 1; dz++)
					for (let dx = -1; dx <= 1; dx++) {
						if (hasFluid(readState(x + dx, y + dy, z + dz) || "")) return true;
					}
		return false;
	}

	private createBlockStateReader(): (x: number, y: number, z: number) => string | undefined {
		const wrapper = this.schematicWrapper;
		if (!this.isMultiRegion()) return (x, y, z) => wrapper.get_block_string(x, y, z);
		const blocks = new SchematicBlocks(wrapper);
		return (x, y, z) => blocks.readState(x, y, z);
	}

	private async refreshFluidSurface(): Promise<void> {
		const previous = this.surfaceWater;
		const replacements = await this.buildFluidSurface(this);
		const sections = new Set([
			...(previous?.sections.keys() ?? []),
			...(this.surfaceWater?.sections.keys() ?? []),
		]);
		if (sections.size) {
			replacements.push(...(await this.buildSurfaceSections(sections)));
			this.meshes = this.meshes.filter((mesh) => {
				if (!mesh.userData.surfaceMesh || !sections.has(mesh.userData.surfaceSection)) return true;
				this.group.remove(mesh);
				mesh.geometry.dispose();
				return false;
			});
		}
		previous?.material.dispose();
		const materials = new Set<THREE.Material>();
		this.meshes = this.meshes.filter((mesh) => {
			if (!mesh.userData.fluidMesh) return true;
			this.group.remove(mesh);
			mesh.geometry.dispose();
			for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material])
				materials.add(material);
			return false;
		});
		materials.forEach((material) => material.dispose());
		this.applyPropertiesToObjects(replacements);
		if (replacements.length) this.group.add(...replacements);
		this.meshes.push(...replacements);
		this.animatedSurfaces = this.meshes.filter((mesh) => mesh.userData.animatedSurface);
		this.schematicRenderer.invalidate();
	}

	/** One shared surface pass for both the GPU-pull and batched CPU paths. */
	private async buildFluidSurface(schematicObject: SchematicObject): Promise<THREE.Mesh[]> {
		this.bubbleMesh = null;
		try {
			const { buildSchematicFluidMeshes } = await import("../meshing/SchematicFluids");
			const blocks = new SchematicBlocks(schematicObject.schematicWrapper);
			const { origin, size, occupied } = schematicObject.getVisibleGridVolume();
			const fluid = buildSchematicFluidMeshes(
				blocks,
				origin,
				size,
				{ bounds: schematicObject.getMeshRenderingBounds(), hiddenCells: this.hiddenCells },
				() => this.schematicRenderer.cubane.getAssetLoader().getFluidTextures(),
				occupied
			);
			const water = fluid.meshes.filter((mesh) => mesh.name === "fluid:water");
			this.surfaceWater = null;
			if (water.length && fluidPaletteStates(blocks.palette).some(isSurfaceBlock)) {
				this.surfaceWater = {
					material: water[0].material as THREE.ShaderMaterial,
					sections: fluidSurfaceBatches(water),
				};
				for (const mesh of water) mesh.geometry.dispose();
				fluid.meshes = fluid.meshes.filter((mesh) => !water.includes(mesh));
			}
			if (fluid.bubbleCells.length) {
				const { buildBubbleMesh } = await import("../meshing/BubbleColumns");
				const texture = await this.schematicRenderer.cubane
					.getAssetLoader()
					.getTexture("particle/bubble");
				this.bubbleMesh = buildBubbleMesh(fluid.bubbleCells, texture);
				if (this.bubbleMesh) fluid.meshes.push(this.bubbleMesh);
			}
			for (const mesh of fluid.meshes) mesh.userData.fluidMesh = true;
			console.log(
				`[FluidMesh] ${fluid.cells.toLocaleString()} fluid cells → ${fluid.meshes.length} meshes in ${fluid.ms.toFixed(0)}ms`
			);
			return fluid.meshes;
		} catch (e) {
			console.warn("[FluidMesh] failed, fluids will not render:", e);
			return [];
		}
	}

	/** Shared front half of the GPU build paths: palette precompute + grid extraction. */
	private async extractGpuGrid(
		schematicObject: any,
		volume: GridVolume,
		fluidSurface = false
	): Promise<{
		builder: any;
		paletteData: any[];
		materials: any[];
		grid: Uint32Array;
		sx: number;
		sy: number;
		sz: number;
		origin: BlockCoordinates;
		entityCells: Array<{ x: number; y: number; z: number; block: string; axis?: [number, number] }>;
	}> {
		const schematic = schematicObject.schematicWrapper;
		const {
			origin,
			size: [sx, sy, sz],
		} = volume;
		const blocks = new SchematicBlocks(schematic);
		await this.worldMeshBuilder.precomputePaletteGeometries(blocks.palette, fluidSurface);
		const { grid, indexOffset } = extractVisibleGrid(
			blocks,
			blocks.palette,
			sx,
			sy,
			sz,
			{ bounds: schematicObject.getMeshRenderingBounds(), hiddenCells: this.hiddenCells },
			origin
		);
		this.gpuBuilt = true;
		const wmb: any = this.worldMeshBuilder;
		const rawPaletteData = wmb.paletteCache?.paletteGeometryData;
		const paletteData =
			indexOffset && rawPaletteData
				? rawPaletteData.map((p: any) => ({ ...p, index: p.index + indexOffset }))
				: rawPaletteData;
		if (!paletteData || !Array.isArray(paletteData)) {
			throw new Error("[GpuBuild] paletteGeometryData unavailable (stale cache path)");
		}
		const materials = wmb.paletteCache?.globalMaterials || [];
		const builder = await this.getGpuMeshBuilder();
		// entity-rendered blocks (chests) bypass the record path: their GLTF textures
		// don't match the atlas layout, so pulled records render them black. Collect
		// their cells, zero them from the grid (no ghost boxes), and build them as
		// conventional meshes with their own materials in the pull build path.
		// water/lava REMOVED from the bypass: the record path now renders them
		// correctly (atlas tiles, animation, opaque stable color) — keeping a second
		// water renderer on raw un-normalized strip textures made bypass patches
		// adjacent to record patches visibly darker ("water changes color")
		const ENTITY_FAMILY =
			/minecraft:(trapped_chest|ender_chest|chest|(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?copper_chest|(?:waxed_)?(?:(?:exposed|weathered|oxidized)_)?copper_golem_statue|firefly_bush|(?:potted_)?open_eyeblossom|redstone_wire|kelp|kelp_plant|seagrass|tall_seagrass)(\[|\s|$)/;
		const entityPalette = new Set<number>();
		(blocks.palette || []).forEach((e: any, i: number) => {
			if (ENTITY_FAMILY.test(e?.name || e?.Name || "")) entityPalette.add(i + indexOffset);
		});
		const fullStates = fluidPaletteStates(blocks.palette);
		let entityCells: Array<{ x: number; y: number; z: number; block: string }> = [];
		if (entityPalette.size > 0) {
			for (let y = 0; y < sy; y++)
				for (let z = 0; z < sz; z++)
					for (let x = 0; x < sx; x++) {
						const gi = (y * sz + z) * sx + x;
						const p = grid[gi];
						if (p === 0 || !entityPalette.has(p)) continue;
						// FULL blockstate (astra): facing/connectivity/power select different
						// models & rotations — the bare name renders wrong shapes and no facing.
						// get_block returns name-only; get_block_with_properties carries state.
						const wx = x + origin[0],
							wy = y + origin[1],
							wz = z + origin[2];
						const full =
							fullStates[p - indexOffset] || schematic.get_block_string?.(wx, wy, wz) || "";
						entityCells.push({ x: wx, y: wy, z: wz, block: full });
						grid[gi] = 0;
					}
		}
		return { builder, paletteData, materials, grid, sx, sy, sz, origin, entityCells };
	}

	public async buildSchematicMeshesBatched(
		schematicObject: SchematicObject,
		chunkDimensions: any = {
			chunkWidth: 16,
			chunkHeight: 16,
			chunkLength: 16,
		},
		useCachedBounds = false
	): Promise<{
		meshes: THREE.Object3D[];
		chunkMap: Map<string, THREE.Object3D[]>;
	}> {
		if (!useCachedBounds) schematicObject.invalidateSchematicData();
		const overallStartTime = performance.now();
		const schematic = schematicObject.schematicWrapper;

		let __pt = performance.now();
		// STEP 1: Initialize pipeline
		this.reportBuildProgress("Initializing batched pipeline...", 0.05);

		const blocks = new SchematicBlocks(schematic);
		performanceMonitor.startOperation("Palette Precomputation");
		await this.worldMeshBuilder.precomputePaletteGeometries(blocks.palette, true);
		performanceMonitor.endOperation("Palette Precomputation");

		console.log(`[PhaseTiming] palette+t0: ${(performance.now() - __pt).toFixed(0)}ms`);
		__pt = performance.now();
		// STEP 2: Create chunk iterator
		this.reportBuildProgress("Creating chunk iterator...", 0.1);

		performanceMonitor.startOperation("Chunk Iterator Creation");
		const meshBounds = schematicObject.getMeshRenderingBounds();
		const iterator = blocks.create_lazy_chunk_iterator(
			chunkDimensions.chunkWidth,
			chunkDimensions.chunkHeight,
			chunkDimensions.chunkLength,
			"bottom_up",
			0,
			0,
			0,
			meshBounds
		);
		performanceMonitor.endOperation("Chunk Iterator Creation");

		const totalChunks = iterator.total_chunks();

		if (totalChunks === 0) {
			iterator.free?.();
			this.reportBuildProgress("Schematic build complete (no chunks)", 1.0, 0, 0);
			return { meshes: [], chunkMap: new Map() };
		}

		console.log(`[PhaseTiming] iterator: ${(performance.now() - __pt).toFixed(0)}ms`);
		__pt = performance.now();
		// STEP 3: Collect all chunk data
		this.reportBuildProgress("Collecting chunk data...", 0.15, totalChunks, 0);

		const allChunks: Array<{
			blocks: Int32Array;
			chunk_x: number;
			chunk_y: number;
			chunk_z: number;
		}> = [];

		for (const chunkData of readChunks(iterator)) {
			if (chunkData.blocks.length === 0) continue;

			// Convert blocks to Int32Array
			const blocks = chunkData.blocks;
			let blocksArray: Int32Array;

			if (blocks instanceof Int32Array) {
				blocksArray = blocks;
			} else {
				blocksArray = new Int32Array(blocks.length * 4);
				for (let i = 0; i < blocks.length; i++) {
					const block = blocks[i];
					blocksArray[i * 4] = block[0];
					blocksArray[i * 4 + 1] = block[1];
					blocksArray[i * 4 + 2] = block[2];
					blocksArray[i * 4 + 3] = block[3];
				}
			}

			if (this.hiddenCells.size) {
				const filtered: number[] = [];
				for (let i = 0; i + 3 < blocksArray.length; i += 4)
					if (
						!this.hiddenCells.has(`${blocksArray[i]},${blocksArray[i + 1]},${blocksArray[i + 2]}`)
					)
						filtered.push(
							blocksArray[i],
							blocksArray[i + 1],
							blocksArray[i + 2],
							blocksArray[i + 3]
						);
				if (!filtered.length) continue;
				if (filtered.length !== blocksArray.length) blocksArray = Int32Array.from(filtered);
			}
			allChunks.push({
				blocks: blocksArray,
				chunk_x: chunkData.chunk_x,
				chunk_y: chunkData.chunk_y,
				chunk_z: chunkData.chunk_z,
			});
		}

		// Apply rendering bounds: drop whole chunks that don't intersect, and
		// filter individual blocks in chunks that overlap the slice. The
		// batched worker path doesn't accept renderingBounds, so we strip
		// the blocks here before they ever leave the main thread.
		const bounds = meshBounds.enabled ? meshBounds : undefined;
		const chunksToProcess: Array<{
			blocks: Int32Array;
			chunk_x: number;
			chunk_y: number;
			chunk_z: number;
			apronBlocks?: Int32Array;
		}> = bounds ? this.applyBoundsToChunks(allChunks, bounds, chunkDimensions) : allChunks;

		// Attach each chunk's neighbour "apron" so faces on chunk seams cull against
		// the adjacent chunk (computed from the bounds-filtered set so it matches what
		// actually renders). Built once, linear in block count.
		const chunkAprons = this.computeChunkAprons(chunksToProcess, chunkDimensions);
		for (const c of chunksToProcess) {
			c.apronBlocks = chunkAprons.get(`${c.chunk_x},${c.chunk_y},${c.chunk_z}`);
		}

		console.log(`[PhaseTiming] chunks+aprons: ${(performance.now() - __pt).toFixed(0)}ms`);
		__pt = performance.now();
		// STEP 4: Process all chunks in batch mode
		this.reportBuildProgress("Processing chunks in BATCH mode...", 0.2, totalChunks, 0);
		performanceMonitor.startOperation("Process All Chunks");

		let processedCount = 0;
		const batchedMeshes = await this.worldMeshBuilder.processChunksBatched(
			chunksToProcess,
			(processed, total) => {
				processedCount = processed;
				const progress = 0.2 + (processed / total) * 0.7;
				this.reportBuildProgress(`Batch processing chunks...`, progress, total, processed);
			}
		);

		batchedMeshes.push(...(await this.buildFluidSurface(schematicObject)));

		performanceMonitor.endOperation("Process All Chunks");

		console.log(`[PhaseTiming] wasm-batch: ${(performance.now() - __pt).toFixed(0)}ms`);
		__pt = performance.now();
		// STEP 5: Add meshes to scene
		this.reportBuildProgress(
			"Adding batched meshes to scene...",
			0.95,
			totalChunks,
			processedCount
		);

		// Each render uploads the meshes added since the last one. A fixed two meshes per
		// frame meant hundreds of full renders on big builds (12s+); grow the batch while
		// frames stay cheap and shrink it when an upload frame runs long.
		let perFrame = 2;
		for (let i = 0; i < batchedMeshes.length && !this.disposed; ) {
			const end = Math.min(i + perFrame, batchedMeshes.length);
			for (; i < end; i++) this.group.add(batchedMeshes[i]);
			const t0 = performance.now();
			this.schematicRenderer.renderManager?.render();
			const frame = performance.now() - t0;
			perFrame = frame < 12 ? perFrame * 2 : Math.max(1, Math.floor(perFrame / 2));
			this.reportBuildProgress("Uploading meshes...", 0.9 + (i / batchedMeshes.length) * 0.1);
			if (i < batchedMeshes.length) await waitForFrame("upload");
		}

		this.group.updateMatrixWorld(true);

		const totalTime = performance.now() - overallStartTime;

		this.reportBuildProgress("Build complete!", 1.0, totalChunks, processedCount);

		// Dispatch completion event
		if (!this.disposed && typeof window !== "undefined") {
			const timers = (this.batchedCompletionTimers ??= new Set());
			const timer = setTimeout(() => {
				timers.delete(timer);
				window.dispatchEvent(
					new CustomEvent("schematicRenderComplete", {
						detail: {
							schematicId: this.id,
							schematicName: this.name,
							totalChunks,
							processedChunks: processedCount,
							buildTimeMs: totalTime,
							meshCount: batchedMeshes.length,
							optimized: true,
							batched: true,
						},
					})
				);
			}, 100);
			timers.add(timer);
		}

		console.log(`[PhaseTiming] scene-add: ${(performance.now() - __pt).toFixed(0)}ms`);
		return {
			meshes: batchedMeshes,
			chunkMap: new Map([["batched", batchedMeshes]]),
		};
	}

	public async buildSchematicMeshesInstanced(
		schematicObject: SchematicObject,
		useCachedBounds = false
	): Promise<{
		meshes: THREE.Object3D[];
		chunkMap: Map<string, THREE.Object3D[]>;
	}> {
		if (!useCachedBounds) schematicObject.invalidateSchematicData();
		const overallStartTime = performance.now();

		// Initialize instanced rendering
		await this.worldMeshBuilder.precomputePaletteGeometries(
			new SchematicBlocks(this.schematicWrapper).palette,
			true
		);

		this.worldMeshBuilder.enableInstancedRendering(this.group, true);

		// Render entire schematic using instanced rendering
		await this.worldMeshBuilder.renderSchematicInstanced(schematicObject);

		const totalTime = performance.now() - overallStartTime;

		// Return instanced meshes from scene graph
		const instancedMeshes = Array.from(this.group.children);
		instancedMeshes.push(...(await this.buildFluidSurface(schematicObject)));

		// Dispatch completion event
		if (typeof window !== "undefined") {
			window.dispatchEvent(
				new CustomEvent("schematicRenderComplete", {
					detail: {
						schematicId: this.id,
						schematicName: this.name,
						buildTimeMs: totalTime,
						meshCount: instancedMeshes.length,
						optimized: true,
						instanced: true, // Flag for instanced rendering
					},
				})
			);
		}

		return { meshes: instancedMeshes, chunkMap: new Map() };
	}

	/**
	 * Creates or updates the rendering bounds helper visualization
	 */
	private createRenderingBoundsHelper(visible: boolean = true): void {
		this.disposeRenderingBoundsHelper();
		if (!visible || !this.renderingBounds.enabled) return;

		const { min, max } = this.getMeshRenderingBounds();
		if (
			!(
				Math.ceil(min.x) < Math.ceil(max.x) &&
				Math.ceil(min.y) < Math.ceil(max.y) &&
				Math.ceil(min.z) < Math.ceil(max.z)
			)
		)
			return;

		const box = new THREE.Box3(min.clone().addScalar(-0.5), max.clone().addScalar(-0.5));
		const helper = new THREE.Box3Helper(box, new THREE.Color(0x00ff00));
		this.renderingBounds.helper = helper;
		this.group.add(helper);
	}

	private disposeRenderingBoundsHelper(): void {
		const helper = this.renderingBounds?.helper;
		if (!helper) return;
		helper.removeFromParent();
		helper.dispose();
		this.renderingBounds.helper = undefined;
	}

	/**
	 * Sets the rendering bounds for this schematic
	 * @param min Minimum coordinates for rendering
	 * @param max Maximum coordinates for rendering
	 * @param showHelper Whether to show a visual helper for the bounds
	 */
	public setRenderingBounds(
		min: THREE.Vector3 | number[],
		max: THREE.Vector3 | number[],
		showHelper: boolean = true
	): void {
		this.applyRenderingBounds(min, max, true, showHelper);
	}

	private applyRenderingBounds(
		min: THREE.Vector3 | number[],
		max: THREE.Vector3 | number[],
		enabled: boolean,
		showHelper: boolean
	): void {
		this.renderingBounds.min = Array.isArray(min)
			? new THREE.Vector3(min[0], min[1], min[2])
			: min.clone();
		this.renderingBounds.max = Array.isArray(max)
			? new THREE.Vector3(max[0], max[1], max[2])
			: max.clone();
		this.renderingBounds.enabled = enabled;
		this.showRenderingBoundsHelper(showHelper);
		void this.enqueueEdit(() => this.rebuildMeshNow());
	}

	/**
	 * Updates rendering bounds without triggering rebuild - just emits change event
	 */
	private updateRenderingBounds(): void {
		// Just emit change event, don't rebuild automatically
		this.emitPropertyChanged("renderingBounds", {
			min: this.renderingBounds.min.toArray(),
			max: this.renderingBounds.max.toArray(),
			enabled: this.renderingBounds.enabled,
		});
	}

	/**
	 * Shows or hides the rendering bounds helper
	 * @param visible Whether the helper should be visible
	 */
	public showRenderingBoundsHelper(visible: boolean): void {
		this.boundsHelperVisible = visible;
		this.createRenderingBoundsHelper(visible);
	}

	/**
	 * Resets or disables the adjustable rendering bounds.
	 */
	public resetRenderingBounds(disable = false): void {
		const { min, max } = this.getFullRenderingBounds();
		this.applyRenderingBounds(min, max, !disable, !disable);
	}

	public async getMeshes(): Promise<THREE.Object3D[]> {
		await this.meshesReady;
		await this.editQueue;
		return Array.from(this.group.children);
	}

	// Update chunk management methods to handle Object3D
	public getChunkObjectsAt(
		chunkX: number,
		chunkY: number,
		chunkZ: number
	): THREE.Object3D[] | null {
		const key = `${chunkX},${chunkY},${chunkZ}`;
		return this.chunkMeshes.get(key) || null;
	}

	public setChunkObjectsAt(
		chunkX: number,
		chunkY: number,
		chunkZ: number,
		objects: THREE.Object3D[]
	) {
		const key = `${chunkX},${chunkY},${chunkZ}`;
		this.chunkMeshes.set(key, objects);
	}

	// Keep the old method names for backward compatibility
	public getChunkMeshAt(chunkX: number, chunkY: number, chunkZ: number): THREE.Mesh[] | null {
		return this.getChunkObjectsAt(chunkX, chunkY, chunkZ) as THREE.Mesh[] | null;
	}

	public setChunkMeshAt(chunkX: number, chunkY: number, chunkZ: number, meshes: THREE.Mesh[]) {
		this.setChunkObjectsAt(chunkX, chunkY, chunkZ, meshes);
	}

	// Optimized material update method
	private updateMeshMaterials(property: "opacity") {
		this.materialStates ??= new WeakMap();
		this.group.traverse((child) => {
			if (!(child instanceof THREE.Mesh)) return;
			// Some direct callers create meshes before applyProperties; isolate registry
			// materials here too, without changing visibility or helper state.
			this.applyPropertiesToObjects([child]);
		});
		this.updateGroupVisibility();
		this.emitPropertyChanged("material", { property, value: this.opacity });
	}

	public suppressRendering(suppressed: boolean): void {
		this.renderingSuppressed = suppressed;
		this.updateGroupVisibility();
	}

	private updateGroupVisibility(): void {
		this.group.visible = this.visible && this.opacity > 0 && !this.renderingSuppressed;
	}

	private updateMeshVisibility() {
		this.updateGroupVisibility();
		if (
			this.visible &&
			this.hasBuiltMeshes === false &&
			!this.visibilityBuildPending &&
			!this.disposed
		) {
			this.visibilityBuildPending = true;
			void this.rebuildMesh()
				.catch((error) => console.error("Failed to show schematic", error))
				.finally(() => {
					this.visibilityBuildPending = false;
				});
		}
		// Emit event if necessary
		this.emitPropertyChanged("visibility", this.visible);
	}

	public async updateMesh(): Promise<void> {
		return this.enqueueEdit(() => this.updateMeshNow());
	}

	private async updateMeshNow() {
		this.markSchematicChanged();
		this.clearBuiltMeshes();
		if (this.visible && !this.disposed) await this.buildMeshes();
		this.schematicRenderer.invalidate?.();
	}

	/** Release meshes and GPU-owned tables, including detached progressive batches. */
	private clearBuiltMeshes(): void {
		this.setEntityHitboxesVisible(false);
		this.entityAssets?.dispose();
		this.entityAssets = undefined;
		this.entityObjects = [];
		this.entityInstancingStats = undefined;
		this.disposeRenderingBoundsHelper();
		const roots = new Set<THREE.Object3D>([...this.meshes, ...this.group.children]);
		for (const objects of this.chunkMeshes?.values() ?? [])
			for (const object of objects) roots.add(object);
		const cached = new Set<THREE.Material>(this.surfaceMaterials?.values() ?? []);
		if (this.endPortalMaterial) cached.add(this.endPortalMaterial);
		const geometry = new Set<THREE.BufferGeometry>();
		const materials = new Set<THREE.Material>();
		for (const material of this.ownedMaterialCopies ?? []) materials.add(material);
		for (const root of roots) {
			if (root.name.startsWith("region_")) continue;
			root.traverse((child) => {
				if (!(child instanceof THREE.Mesh)) return;
				if (typeof child.userData.releaseRecordResources === "function") return;
				if (child.geometry) geometry.add(child.geometry);
				for (const material of Array.isArray(child.material) ? child.material : [child.material])
					if (
						material &&
						!cached.has(material) &&
						!material.userData.surfaceCacheOwned &&
						!material.userData.registryShared
					)
						materials.add(material);
				if (child instanceof THREE.InstancedMesh) child.dispose();
			});
			disposeRecordMeshes([root]);
			this.group.remove(root);
		}
		geometry.forEach((g) => g.dispose());
		materials.forEach((m) => m.dispose());
		this.disposeSurfaceResources();
		this.surfaceWater?.material.dispose();
		this.surfaceWater = null;
		this.materialCopies = new WeakMap();
		this.ownedMaterialCopies = new Set();
		this.materialStates = new WeakMap();
		this.chunkMeshes?.clear();
		this.meshes = [];
		this.bubbleMesh = null;
		this.hasBuiltMeshes = false;
	}

	/** Stop future staging/edit work immediately, then release the settled build. */
	public async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		if (this._propertyWatcherTimer !== null) clearTimeout(this._propertyWatcherTimer);
		this._propertyWatcherTimer = null;
		this.batchedCompletionTimers?.forEach((timer) => clearTimeout(timer));
		this.batchedCompletionTimers?.clear();
		this.group.removeFromParent();
		await Promise.allSettled([this.meshesReady, this.editQueue]);
		this.clearBuiltMeshes();
		this._gpuMeshBuilder?.dispose?.();
		this._gpuMeshBuilder = null;
	}

	public async rebuildMesh(): Promise<void> {
		return this.enqueueEdit(async () => {
			this.markSchematicChanged();
			await this.rebuildMeshNow();
		});
	}

	public async refreshOutdatedMeshes(): Promise<void> {
		return this.enqueueEdit(async () => {
			if (this.hasOutdatedMeshes) await this.rebuildMeshNow();
		});
	}

	private async rebuildMeshNow() {
		performanceMonitor.startOperation(`rebuildMesh-${this.name}`);
		this.invalidateSchematicData();

		// Show progress bar if enabled in renderer options
		const renderer = this.sceneManager?.schematicRenderer;
		if (renderer?.options.enableProgressBar && renderer.uiManager) {
			renderer.uiManager.showProgressBar(`Rebuilding ${this.name}`);
			renderer.uiManager.updateProgress(0.1, "Disposing old meshes...");
		}

		this.clearBuiltMeshes();

		if (renderer?.options.enableProgressBar && renderer.uiManager) {
			renderer.uiManager.updateProgress(0.2, "Building new meshes...");
		}

		// Build new meshes if visible
		if (this.visible) {
			await this.buildMeshes();
		}

		// Hide progress bar when complete
		if (renderer?.options.enableProgressBar && renderer.uiManager) {
			renderer.uiManager.hideProgressBar();
		}

		performanceMonitor.endOperation(`rebuildMesh-${this.name}`);
		this.schematicRenderer.invalidate?.();
	}

	public getSchematicWrapper(): SchematicWrapper {
		return this.schematicWrapper;
	}

	public getRegions(): EditableRegionHighlight[] {
		return this.schematicRenderer.regionManager?.getRegionsForSchematic(this.id) || [];
	}

	public getRegion(name: string): EditableRegionHighlight | undefined {
		// First try scoped name
		const scopedName = `${this.id}_${name}`;
		const region = this.schematicRenderer.regionManager?.getRegion(scopedName);
		if (region) return region;

		// Fallback to raw name if user created it manually without scoping
		return this.schematicRenderer.regionManager?.getRegion(name);
	}

	public createRegion(
		name: string,
		min: { x: number; y: number; z: number },
		maxOrOptions?: { x: number; y: number; z: number } | { color?: number; opacity?: number },
		options?: { color?: number; opacity?: number }
	): EditableRegionHighlight {
		const scopedName = `${this.id}_${name}`;

		let max: { x: number; y: number; z: number };
		let finalOptions = options;

		// Check if 3rd argument (maxOrOptions) is a point (has x, y, z)
		if (
			maxOrOptions &&
			typeof maxOrOptions === "object" &&
			"x" in maxOrOptions &&
			"y" in maxOrOptions &&
			"z" in maxOrOptions
		) {
			max = maxOrOptions as { x: number; y: number; z: number };
		} else {
			// It's options or undefined, so default max to min (single block region)
			max = min;
			// If it's defined (options), use it as options
			if (maxOrOptions) {
				finalOptions = maxOrOptions as { color?: number; opacity?: number };
			}
		}

		return this.schematicRenderer.regionManager!.createRegion(
			scopedName,
			min,
			max,
			this.id,
			finalOptions
		);
	}

	// ========================================================================
	// Definition Region Methods
	// ========================================================================

	/**
	 * Track whether definition regions are currently visible for this schematic
	 */
	private _definitionRegionsVisible: boolean = false;

	/**
	 * Whether definition regions from schematic metadata are currently visible
	 */
	public get definitionRegionsVisible(): boolean {
		return this._definitionRegionsVisible;
	}

	/**
	 * Load definition regions from this schematic's metadata.
	 * Definition regions are stored in NucleationDefinitions metadata,
	 * typically created via CircuitBuilder, Insign, or direct API calls.
	 *
	 * @param autoShow - Whether to immediately show the regions (default: true based on renderer options)
	 * @returns Array of created region names
	 */
	public loadDefinitionRegions(autoShow?: boolean): string[] {
		if (!this.schematicRenderer.regionManager) {
			console.warn(
				"[SchematicObject] RegionManager not available, cannot load definition regions."
			);
			return [];
		}

		const shouldShow =
			autoShow ?? this.schematicRenderer.options.definitionRegionOptions?.showOnLoad ?? true;
		const regionNames = this.schematicRenderer.regionManager.loadDefinitionRegionsFromSchematic(
			this.id,
			shouldShow
		);

		this._definitionRegionsVisible = shouldShow && regionNames.length > 0;

		return regionNames;
	}

	/**
	 * Show all definition regions for this schematic
	 */
	public showDefinitionRegions(): void {
		this.schematicRenderer.regionManager?.showDefinitionRegions(this.id);
		this._definitionRegionsVisible = true;
	}

	/**
	 * Hide all definition regions for this schematic
	 */
	public hideDefinitionRegions(): void {
		this.schematicRenderer.regionManager?.hideDefinitionRegions(this.id);
		this._definitionRegionsVisible = false;
	}

	/**
	 * Toggle visibility of all definition regions for this schematic
	 * @returns The new visibility state
	 */
	public toggleDefinitionRegions(): boolean {
		const isVisible =
			this.schematicRenderer.regionManager?.toggleDefinitionRegions(this.id) ?? false;
		this._definitionRegionsVisible = isVisible;
		return isVisible;
	}

	/**
	 * Check if this schematic has any definition regions loaded
	 */
	public hasDefinitionRegions(): boolean {
		return this.schematicRenderer.regionManager?.hasDefinitionRegions(this.id) ?? false;
	}

	/**
	 * Get the names of all definition regions for this schematic
	 */
	public getDefinitionRegionNames(): string[] {
		// First get regions from schematic wrapper metadata
		const metadataRegions = this.schematicWrapper.getDefinitionRegionNames();
		return Array.from(metadataRegions);
	}

	/**
	 * Get a definition region by its original name (from schematic metadata).
	 * Returns the EditableRegionHighlight if loaded, or undefined.
	 */
	public getDefinitionRegion(name: string): EditableRegionHighlight | undefined {
		const scopedName = `${this.id}_defRegion_${name}`;
		return this.schematicRenderer.regionManager?.getRegion(scopedName);
	}

	/**
	 * Remove all loaded definition regions for this schematic
	 */
	public removeDefinitionRegions(): void {
		this.schematicRenderer.regionManager?.removeDefinitionRegions(this.id);
		this._definitionRegionsVisible = false;
	}

	/**
	 * Creates a callable JavaScript function from this schematic using region-based IO.
	 * This allows you to treat the schematic as a black-box function in JS.
	 *
	 * @param inputs List of input definitions
	 * @param outputs List of output definitions
	 * @returns A callable object to run the circuit
	 */
	public createCircuitFunction(
		inputs: Array<{
			name: string;
			bits: number;
			region:
				| { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
				| string
				| DefinitionRegionWrapper;
			signed?: boolean;
			mode?: "binary" | "signal";
			blockFilter?: string | string[];
			sort?: string | SortStrategyWrapper;
		}>,
		outputs: Array<{
			name: string;
			bits: number;
			region:
				| { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
				| string
				| DefinitionRegionWrapper;
			signed?: boolean;
			mode?: "binary" | "signal";
			blockFilter?: string | string[];
			sort?: string | SortStrategyWrapper;
		}>
	) {
		// Dynamic import to avoid circular dependencies if any, and access the exported builders
		// We use the schematicWrapper instance we already have

		// 1. Build the Circuit using CircuitBuilderWrapper
		// This uses the new high-level API which handles layout building and executor creation
		let builder = new CircuitBuilderWrapper(this.schematicWrapper);

		// Helper to resolve region
		const resolveRegion = (
			region:
				| { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
				| string
				| DefinitionRegionWrapper,
			filters?: string | string[]
		) => {
			let defRegion: DefinitionRegionWrapper;

			if (region instanceof DefinitionRegionWrapper) {
				defRegion = region;
			} else if (typeof region === "string") {
				// Try using getRegion to handle scoping automatically
				const regionObj = this.getRegion(region);
				if (!regionObj) {
					throw new Error(`Region '${region}' not found in RegionManager`);
				}
				// Use the region's native conversion method, passing the schematic for filtering
				defRegion = regionObj.toDefinitionRegion(this.schematicWrapper);
			} else {
				// It's a simple bounds object
				defRegion = DefinitionRegionWrapper.fromBounds(
					new BlockPosition(region.min.x, region.min.y, region.min.z),
					new BlockPosition(region.max.x, region.max.y, region.max.z)
				);
			}

			// Apply additional filters from arguments if provided
			// Note: If the region itself already applied filters (in toDefinitionRegion),
			// these will be applied ON TOP (intersection or union depending on intent, here usually filtering further)
			// But actually, toDefinitionRegion returns the filtered points.
			// filterByBlock returns a subset. So applying another filterByBlock intersects.

			// However, the previous logic was: if filters provided, filter the box.
			// Now: if region has internal filters, it returns filtered points.
			// If we also provide filters here, we probably want to apply them too.

			if (filters) {
				const filterList = Array.isArray(filters) ? filters : [filters];
				if (filterList.length > 0) {
					// Apply first filter
					const filteredRegion = defRegion.filterByBlock(this.schematicWrapper, filterList[0]);

					// Apply subsequent filters and union results (OR logic)
					for (let i = 1; i < filterList.length; i++) {
						const nextFiltered = defRegion.filterByBlock(this.schematicWrapper, filterList[i]);
						filteredRegion.unionInto(nextFiltered);
						nextFiltered.free();
					}

					// If defRegion was created locally or returned new from toDefinitionRegion, we should free it
					if (!(region instanceof DefinitionRegionWrapper)) {
						defRegion.free();
					}

					defRegion = filteredRegion;
				}
			}

			return defRegion;
		};

		// Helper to resolve sort strategy
		const resolveSort = (sort?: string | SortStrategyWrapper): SortStrategyWrapper | undefined => {
			if (!sort) return undefined;
			if (sort instanceof SortStrategyWrapper) return sort;
			if (typeof sort === "string") {
				return SortStrategyWrapper.fromString(sort);
			}
			return undefined;
		};

		// Add Inputs
		for (const input of inputs) {
			// If using signal mode (packed4), force bits to be at least 4 to match layout expectations
			const effectiveBits = input.mode === "signal" && input.bits < 4 ? 4 : input.bits;

			const type = input.signed
				? IoTypeWrapper.signedInt(effectiveBits)
				: IoTypeWrapper.unsignedInt(effectiveBits);

			const region = resolveRegion(input.region, input.blockFilter);
			const sortStrategy = resolveSort(input.sort);

			if (input.mode === "signal") {
				const layout = LayoutFunctionWrapper.packed4();
				if (sortStrategy) {
					builder = builder.withInputSorted(input.name, type, layout, region, sortStrategy);
				} else {
					builder = builder.withInput(input.name, type, layout, region);
				}
			} else {
				// Use Auto for default/binary mode
				if (sortStrategy) {
					builder = builder.withInputAutoSorted(input.name, type, region, sortStrategy);
				} else {
					builder = builder.withInputAuto(input.name, type, region);
				}
			}
		}

		// Add Outputs
		for (const output of outputs) {
			// If using signal mode (packed4), force bits to be at least 4 to match layout expectations
			const effectiveBits = output.mode === "signal" && output.bits < 4 ? 4 : output.bits;

			const type = output.signed
				? IoTypeWrapper.signedInt(effectiveBits)
				: IoTypeWrapper.unsignedInt(effectiveBits);

			const region = resolveRegion(output.region, output.blockFilter);
			const sortStrategy = resolveSort(output.sort);

			if (output.mode === "signal") {
				const layout = LayoutFunctionWrapper.packed4();
				if (sortStrategy) {
					builder = builder.withOutputSorted(output.name, type, layout, region, sortStrategy);
				} else {
					builder = builder.withOutput(output.name, type, layout, region);
				}
			} else {
				// Use Auto for default/binary mode
				if (sortStrategy) {
					builder = builder.withOutputAutoSorted(output.name, type, region, sortStrategy);
				} else {
					builder = builder.withOutputAuto(output.name, type, region);
				}
			}
		}

		// Build directly to executor
		const executor = builder.build();

		// 4. Return the Interface
		return {
			run: (
				inputValues: Record<string, number | boolean>,
				maxTicks = 1000,
				mode: "stable" | "fixed" = "stable"
			) => {
				// Sanitize inputs: Convert booleans to numbers (1/0)
				const sanitizedInputs: Record<string, number> = {};
				for (const [key, val] of Object.entries(inputValues)) {
					sanitizedInputs[key] = typeof val === "boolean" ? (val ? 1 : 0) : val;
				}

				let executionMode;
				if (mode === "fixed") {
					executionMode = ExecutionModeWrapper.fixedTicks(maxTicks);
				} else {
					executionMode = ExecutionModeWrapper.untilStable(2, maxTicks);
				}

				const result = executor.execute(sanitizedInputs, executionMode);
				return result;
			},
			reset: () => executor.reset(),
			sync: async () => {
				const updatedSchematic = executor.syncToSchematic();
				// Update the wrapper reference to the new state
				this.schematicWrapper = updatedSchematic;
				// Rebuild visuals
				await this.rebuildMesh();
				// Return the current outputs for convenience
				// Note: This requires polling the outputs again from the executor if we want the latest values
				// But since syncToSchematic consumes the simulation state, we might not be able to query outputs directly afterwards
				// unless we re-create the executor or if syncToSchematic keeps the simulation alive.
				// Based on mchprs logic, sync usually updates the schematic data.
			},
			executor,
		};
	}

	public getBlockEntitiesMap(meshCoordinates = false): Map<string, any> {
		this.refreshSchematicCaches();
		if (this.blockEntitiesMap === null) {
			this.blockEntitiesMap = new Map();
			const entities = this.schematicWrapper.get_all_block_entities() || [];
			for (const entity of entities) {
				if (entity && entity.position && entity.position.length === 3) {
					const key = `${entity.position[0]},${entity.position[1]},${entity.position[2]}`;
					this.blockEntitiesMap.set(key, entity);
				}
			}
		}
		const clip = this.layerSourceBounds;
		if (meshCoordinates || !clip) return this.blockEntitiesMap;
		const visible = new Map<string, any>();
		for (const entity of this.blockEntitiesMap.values()) {
			const [x, y, z] = entity.position;
			if (!containsCell(clip, x, y, z)) continue;
			const position = [x - clip.min[0], y - clip.min[1], z - clip.min[2]];
			visible.set(position.join(","), { ...entity, position });
		}
		return visible;
	}

	public async setBlockNoRebuild(position: THREE.Vector3 | number[], blockType: string) {
		// performanceMonitor.startOperation("setBlockNoRebuild"); // Too much overhead for bulk operations
		const cell = this.toSourceCell(position);
		if (!cell) return;

		if (this.isMultiRegion()) writeRegionalBlocks(this.schematicWrapper, [[cell, blockType]]);
		else this.schematicWrapper.set_block(...cell, blockType);

		// Invalidate cached dimensions since we modified the schematic
		this.markSchematicChanged();

		// performanceMonitor.endOperation("setBlockNoRebuild");
	}

	public async setBlockWithNbt(
		position: THREE.Vector3 | number[],
		blockType: string,
		nbtData: Record<string, string>
	) {
		const cell = this.toSourceCell(position);
		if (!cell) return;
		performanceMonitor.startOperation("setBlockWithNbt");

		if (this.isMultiRegion())
			writeRegionalBlocks(this.schematicWrapper, [[cell, blockType]], nbtData);
		else this.schematicWrapper.setBlockWithNbt(...cell, blockType, nbtData);
		this.markSchematicChanged();
		performanceMonitor.endOperation("setBlockWithNbt");
	}

	/**
	 * Compiles Insign annotations from sign blocks in the schematic
	 * @returns Raw Insign data (DslMap) or null if compilation fails
	 */
	public compileInsign(): any {
		try {
			return this.schematicWrapper.compileInsign();
		} catch (e) {
			console.warn("[SchematicObject] Insign compilation failed:", e);
			return null;
		}
	}

	private enqueueEdit<T>(operation: () => Promise<T>): Promise<T> {
		const run = this.editQueue.then(async () => {
			try {
				await this.meshesReady;
			} catch {
				// Wait for the initial build to settle without blocking recovery operations.
				// Its original promise still reports the failure to initial-build callers.
			}
			if (this.disposed) throw new Error("Schematic has been disposed");
			return operation();
		});
		this.editQueue = run.then(
			() => {},
			() => {}
		);
		return run;
	}

	public async setBlock(position: THREE.Vector3 | number[], blockType: string) {
		return this.setBlocks([[position, blockType]]);
	}

	/**
	 * Write block states at source coordinates without rebuilding meshes. Block entity
	 * data is dropped where the block id changes. Callers present the change themselves,
	 * e.g. by building a fresh copy off-screen (see SchematicViewer.replaceBlocks).
	 */
	public writeBlockStates(
		updates: ReadonlyArray<readonly [BlockCoordinates, string]>
	): Promise<void> {
		return this.enqueueEdit(async () => {
			if (!updates.length) return;
			writeRegionalBlocks(this.schematicWrapper, updates);
			this.markSchematicChanged();
		});
	}

	/** Put back a copy taken with schematicWrapper.toSnapshot(), without rebuilding meshes. */
	public restoreSnapshot(snapshot: Uint8Array): Promise<void> {
		return this.enqueueEdit(async () => {
			this.schematicWrapper.fromSnapshot(snapshot);
			this.markSchematicChanged();
		});
	}

	public async setBlocks(blocks: [THREE.Vector3 | number[], string][]): Promise<void> {
		if (!blocks.length) return;
		const requested = blocks.map(
			([point, state]) =>
				[
					(Array.isArray(point)
						? new THREE.Vector3(...(point as [number, number, number]))
						: point.clone()
					).roundToZero(),
					state,
				] as const
		);
		// Serialize edits so async texture preparation cannot apply an older edit last.
		return this.enqueueEdit(async () => {
			const updates = this.layerView
				? requested.flatMap(([point, state]) => {
						const cell = this.toSourceCell(point);
						return cell ? [[new THREE.Vector3(...cell), state] as const] : [];
					})
				: requested;
			if (!updates.length) return;
			const multiRegion = this.isMultiRegion();
			const readState = this.createBlockStateReader();
			let surfacesChanged = false,
				surfaceOnly = true,
				fluidChanged = false;
			const { hasFluid } = await import("../meshing/WaterMesher");
			const positions: THREE.Vector3[] = [];
			for (const [point, blockType] of updates) {
				const position = point;
				const old = readState(position.x, position.y, position.z) || "";
				surfacesChanged ||= isSurfaceBlock(old) || isSurfaceBlock(blockType);
				surfaceOnly &&= this.isSurfaceOnlyState(old) && this.isSurfaceOnlyState(blockType);
				fluidChanged ||= hasFluid(old) || hasFluid(blockType);
				if (!multiRegion)
					this.schematicWrapper.set_block(position.x, position.y, position.z, blockType);
				positions.push(position);
			}
			if (multiRegion) {
				writeRegionalBlocks(
					this.schematicWrapper,
					updates.map(([point, block]) => [point.toArray(), block])
				);
			}
			this.markSchematicChanged();
			const revision = this.schematicRevision;
			if (surfacesChanged && surfaceOnly) {
				await this.refreshSurfaceCells(positions);
				this.builtSchematicRevision = revision;
				return;
			}
			// Opaque or waterlogged transitions also change the main mesher's geometry.
			// Global batches cannot be replaced with a single incremental chunk safely.
			const mode = this.schematicRenderer.options.meshBuildingMode || "incremental";
			if (
				multiRegion ||
				surfacesChanged ||
				fluidChanged ||
				!["immediate", "incremental"].includes(mode)
			) {
				await this.rebuildMeshNow();
				return;
			}
			await this.withBuilder(async () => {
				const source = new SchematicBlocks(this.schematicWrapper);
				await this.worldMeshBuilder.precomputePaletteGeometries(source.palette, true);
				const { chunkWidth, chunkHeight, chunkLength } = this.chunkDimensions;
				const chunks = new Map<string, [number, number, number]>();
				const addChunk = (x: number, y: number, z: number) => {
					const key = `${x},${y},${z}`;
					if (!chunks.has(key)) chunks.set(key, [x, y, z]);
				};
				for (const position of positions) {
					const { x, y, z } = this.getChunkCoordinates(position);
					addChunk(x, y, z);
					const localX = position.x - x * chunkWidth;
					const localY = position.y - y * chunkHeight;
					const localZ = position.z - z * chunkLength;
					// A seam edit can expose or hide the face in the adjacent chunk.
					if (localX === 0) addChunk(x - 1, y, z);
					if (localX === chunkWidth - 1) addChunk(x + 1, y, z);
					if (localY === 0) addChunk(x, y - 1, z);
					if (localY === chunkHeight - 1) addChunk(x, y + 1, z);
					if (localZ === 0) addChunk(x, y, z - 1);
					if (localZ === chunkLength - 1) addChunk(x, y, z + 1);
				}
				for (const chunk of chunks.values()) {
					await this.rebuildChunkNow(...chunk, source);
				}
			});
			if (await this.touchesFluid(positions)) await this.refreshFluidSurface();
			this.builtSchematicRevision = revision;
			this.schematicRenderer.invalidate();
		});
	}

	public async copyRegionFromSchematic(
		sourceSchematicName: string,
		sourceMin?: THREE.Vector3 | number[],
		sourceMax?: THREE.Vector3 | number[],
		targetPosition?: THREE.Vector3 | number[],
		excludeBlocks?: string[],
		rebuild: boolean = false
	) {
		const sourceSchematic =
			this.sceneManager?.schematicRenderer?.schematicManager?.getSchematic(sourceSchematicName);
		if (!sourceSchematic) {
			throw new Error(`Schematic ${sourceSchematicName} not found`);
		}
		if (Array.isArray(sourceMin)) {
			sourceMin = new THREE.Vector3(sourceMin[0], sourceMin[1], sourceMin[2]);
		}
		if (Array.isArray(sourceMax)) {
			sourceMax = new THREE.Vector3(sourceMax[0], sourceMax[1], sourceMax[2]);
		}
		if (Array.isArray(targetPosition)) {
			targetPosition = new THREE.Vector3(targetPosition[0], targetPosition[1], targetPosition[2]);
		}

		let low = sourceMin?.clone().roundToZero();
		let high = sourceMax?.clone().roundToZero();
		const target = (targetPosition?.clone() ?? new THREE.Vector3()).roundToZero().toArray();
		const exclusions = excludeBlocks?.slice() ?? [];
		await this.enqueueEdit(async () => {
			const clip = sourceSchematic.layerSourceBounds;
			// The layer's copy coordinates start at its lower corner.
			if (clip) {
				const origin = new THREE.Vector3(...clip.min);
				low?.add(origin);
				high?.add(origin);
			}
			if (!low || !high) {
				if (clip) {
					low ??= new THREE.Vector3(...clip.min);
					high ??= new THREE.Vector3(...clip.max);
				} else {
					const { min, max } = sourceSchematic.getFullRenderingBounds();
					if (max.some((side, axis) => side <= min[axis])) {
						const allocated = allocatedCopyBounds(sourceSchematic.schematicWrapper);
						if (!allocated) return;
						low ??= new THREE.Vector3(...allocated.min);
						high ??= new THREE.Vector3(...allocated.max);
					} else {
						low ??= new THREE.Vector3(...min);
						high ??= new THREE.Vector3(...max).addScalar(-1);
					}
				}
			}
			const min = low.toArray();
			const max = high.toArray();
			if (min.some((value, axis) => value > max[axis])) return;
			const adjustedTarget = [...target] as BlockCoordinates;
			if (clip) {
				for (let axis = 0; axis < 3; axis++) {
					const start = Math.max(min[axis], clip.min[axis]);
					max[axis] = Math.min(max[axis], clip.max[axis]);
					if (start > max[axis]) return;
					adjustedTarget[axis] += start - min[axis];
					min[axis] = start;
				}
			}
			const destination = this.layerSourceBounds;
			if (destination) {
				for (let axis = 0; axis < 3; axis++) {
					adjustedTarget[axis] += destination.min[axis];
					const start = Math.max(adjustedTarget[axis], destination.min[axis]);
					max[axis] = Math.min(max[axis], min[axis] + destination.max[axis] - adjustedTarget[axis]);
					min[axis] += start - adjustedTarget[axis];
					if (min[axis] > max[axis]) return;
					adjustedTarget[axis] = start;
				}
			}
			copySchematicRegion(
				sourceSchematic.schematicWrapper,
				this.schematicWrapper,
				{ min, max },
				adjustedTarget,
				exclusions,
				clip
			);
			this.markSchematicChanged();
			if (rebuild) await this.rebuildMeshNow();
		});
	}

	// ==== block inspector support (viewer features) ====
	/** Set when the current build came from the GPU path (enables hide-and-rebuild;
	 *  the grid itself is NOT retained — hide re-extracts it, saving sx*sy*sz*4 bytes) */
	public gpuBuilt = false;
	/** Schematic-space cells hidden via the inspector ("x,y,z"); applied on GPU rebuilds */
	public hiddenCells = new Set<string>();

	/** Surface-only inspector edits replace their affected sections in every build mode. */
	public async hideBlockAndRebuild(x: number, y: number, z: number): Promise<boolean> {
		return this.enqueueEdit(async () => {
			const cell = this.toSourceCell([x, y, z]);
			if (!cell) return false;
			[x, y, z] = cell;
			const state = this.createBlockStateReader()(x, y, z) || "";
			if (!state || isAirBlock(state)) return false;
			this.hiddenCells.add(`${x},${y},${z}`);
			if (isSurfaceBlock(state) && this.isSurfaceOnlyState(state)) {
				await this.refreshSurfaceCells([new THREE.Vector3(x, y, z)]);
				return true;
			}
			return this.rebuildAfterEdit();
		});
	}

	public async unhideAllBlocks(): Promise<boolean> {
		return this.enqueueEdit(async () => {
			if (!this.hiddenCells.size) return false;
			const positions = [...this.hiddenCells].map(
				(key) => new THREE.Vector3(...(key.split(",").map(Number) as [number, number, number]))
			);
			const readState = this.createBlockStateReader();
			const surfaceOnly = positions.every(({ x, y, z }) => {
				const state = readState(x, y, z) || "";
				return isSurfaceBlock(state) && this.isSurfaceOnlyState(state);
			});
			this.hiddenCells.clear();
			if (surfaceOnly) {
				await this.refreshSurfaceCells(positions);
				return true;
			}
			return this.rebuildAfterEdit();
		});
	}

	private async rebuildAfterEdit(): Promise<boolean> {
		// Use the normal lifecycle: replace surfaces, fluids and tracked mesh lists too.
		await this.rebuildMeshNow();
		this.schematicRenderer.invalidate();
		return true;
	}

	public getBlock(position: THREE.Vector3 | number[]): string | undefined {
		const cell = this.toSourceCell(position);
		if (!cell) return;
		if (!this.layerView && !this.isMultiRegion()) return this.schematicWrapper.get_block(...cell);
		return this.readPointState(cell)?.split("[", 1)[0];
	}

	public getBlockState({ x, y, z }: { x: number; y: number; z: number }): string | undefined {
		const cell = this.toSourceCell([x, y, z]);
		if (cell) return this.readPointState(cell);
	}

	private readPointState(cell: BlockCoordinates): string | undefined {
		const state = this.createBlockStateReader()(...cell);
		if (state != null || !this.layerSourceBounds) return state;
		const coverage = allocatedCopyBounds(
			this.schematicWrapper,
			this.layerSourceBounds,
			this.schematicRevision
		);
		if (coverage && containsCell(coverage, ...cell)) return "minecraft:air";
	}

	public debugBlock(position: THREE.Vector3 | { x: number; y: number; z: number }) {
		const cell = this.toSourceCell([
			Math.floor(position.x),
			Math.floor(position.y),
			Math.floor(position.z),
		]);
		if (!cell) return;
		const [x, y, z] = cell;

		console.log(`🔍 Debug Block at (${x}, ${y}, ${z}):`);
		const blockType = this.schematicWrapper.get_block(x, y, z);
		console.log(`Type: ${blockType}`);

		try {
			// @ts-ignore
			const blockState = this.schematicWrapper.get_block_with_properties?.(x, y, z);
			if (blockState) {
				console.log(`Properties:`, blockState.properties());
			}
		} catch (e) {
			console.warn("Could not get block properties:", e);
		}

		try {
			const sim = this.schematicWrapper.create_simulation_world();
			console.log(`Redstone Power: ${sim.get_redstone_power(x, y, z)}`);
			// @ts-ignore
			if (sim.is_lit) {
				// @ts-ignore
				console.log(`Is Lit: ${sim.is_lit(x, y, z)}`);
			}
			sim.free();
		} catch (e) {
			console.warn("Could not check simulation state:", e);
		}
	}

	public async replaceBlock(replaceBlock: string, newBlock: string) {
		const blocks: [THREE.Vector3, string][] = [];
		if (this.layerView || this.isMultiRegion()) {
			return this.enqueueEdit(async () => {
				const bounds = this.layerSourceBounds ?? this.getTightBounds();
				if (
					bounds &&
					replaceRegionalBlock(
						this.schematicWrapper,
						replaceBlock,
						newBlock,
						bounds,
						this.layerView
					)
				) {
					this.markSchematicChanged();
					await this.rebuildMeshNow();
				}
			});
		}
		const { min, max } = this.getFullRenderingBounds();
		for (let x = min[0]; x < max[0]; x++)
			for (let y = min[1]; y < max[1]; y++)
				for (let z = min[2]; z < max[2]; z++)
					if (this.schematicWrapper.get_block(x, y, z) === replaceBlock)
						blocks.push([new THREE.Vector3(x, y, z), newBlock]);
		await this.setBlocks(blocks);
	}

	public async addCube(
		position: THREE.Vector3 | number[],
		size: THREE.Vector3 | number[],
		blockType: string
	): Promise<SchematicObject> {
		if (Array.isArray(position)) {
			position = new THREE.Vector3(position[0], position[1], position[2]);
		}
		if (Array.isArray(size)) {
			size = new THREE.Vector3(size[0], size[1], size[2]);
		}

		const blocks: [THREE.Vector3, string][] = [];
		for (let x = 0; x < size.x; x++) {
			for (let y = 0; y < size.y; y++) {
				for (let z = 0; z < size.z; z++) {
					blocks.push([position.clone().add(new THREE.Vector3(x, y, z)), blockType]);
				}
			}
		}

		await this.setBlocks(blocks);
		return this;
	}

	public async rebuildChunkAtPosition(position: THREE.Vector3) {
		const cell = this.toSourceCell(position);
		if (!cell) return;
		const chunkCoords = this.getChunkCoordinates(new THREE.Vector3(...cell));
		await this.rebuildChunk(chunkCoords.x, chunkCoords.y, chunkCoords.z);
	}

	public rebuildAllChunks(): void {
		// Rebuild all chunks by triggering a full mesh rebuild
		this.rebuildMesh();
	}

	private getChunkCoordinates(position: THREE.Vector3): {
		x: number;
		y: number;
		z: number;
	} {
		return {
			x: Math.floor(position.x / this.chunkDimensions.chunkWidth),
			y: Math.floor(position.y / this.chunkDimensions.chunkHeight),
			z: Math.floor(position.z / this.chunkDimensions.chunkLength),
		};
	}

	public async rebuildChunk(chunkX: number, chunkY: number, chunkZ: number) {
		return this.enqueueEdit(async () => {
			const mode = this.schematicRenderer.options.meshBuildingMode || "incremental";
			if (!["incremental", "immediate"].includes(mode)) return this.rebuildMeshNow();
			await this.withBuilder(async () => {
				const source = new SchematicBlocks(this.schematicWrapper);
				await this.worldMeshBuilder.precomputePaletteGeometries(source.palette, true);
				await this.rebuildChunkNow(chunkX, chunkY, chunkZ, source);
			});
			this.schematicRenderer.invalidate();
		});
	}

	private readChunkApron(
		x: number,
		y: number,
		z: number,
		source: SchematicBlocks
	): Int32Array | undefined {
		const { chunkWidth: width, chunkHeight: height, chunkLength: length } = this.chunkDimensions;
		// Read just the six one-block-thick faces. Edges and corners cannot occlude a face.
		const planes = [
			source.readChunk([x - 1, y, z], [1, height, length]),
			source.readChunk([x + width, y, z], [1, height, length]),
			source.readChunk([x, y - 1, z], [width, 1, length]),
			source.readChunk([x, y + height, z], [width, 1, length]),
			source.readChunk([x, y, z - 1], [width, height, 1]),
			source.readChunk([x, y, z + length], [width, height, 1]),
		];
		const elements = planes.reduce(
			(count, plane) => count + (Array.isArray(plane) ? plane.length * 4 : plane.length),
			0
		);
		if (!elements) return;
		const apron = new Int32Array(elements);
		let offset = 0;
		for (const plane of planes) {
			if (Array.isArray(plane)) {
				for (const block of plane) {
					apron.set(block, offset);
					offset += 4;
				}
			} else {
				apron.set(plane, offset);
				offset += plane.length;
			}
		}
		return apron;
	}

	private async rebuildChunkNow(
		chunkX: number,
		chunkY: number,
		chunkZ: number,
		source: SchematicBlocks
	) {
		const chunkOffset = {
			x: chunkX * this.chunkDimensions.chunkWidth,
			y: chunkY * this.chunkDimensions.chunkHeight,
			z: chunkZ * this.chunkDimensions.chunkLength,
		};

		// Check if chunk is outside rendering bounds - if so, just remove it
		const bounds = this.getMeshRenderingBounds();
		if (bounds.enabled) {
			const chunkMaxX = chunkOffset.x + this.chunkDimensions.chunkWidth;
			const chunkMaxY = chunkOffset.y + this.chunkDimensions.chunkHeight;
			const chunkMaxZ = chunkOffset.z + this.chunkDimensions.chunkLength;

			// If the chunk is completely outside rendering bounds, just remove it
			if (
				chunkMaxX <= bounds.min.x ||
				chunkOffset.x >= bounds.max.x ||
				chunkMaxY <= bounds.min.y ||
				chunkOffset.y >= bounds.max.y ||
				chunkMaxZ <= bounds.min.z ||
				chunkOffset.z >= bounds.max.z
			) {
				this.removeChunkObjects(chunkX, chunkY, chunkZ);
				return;
			}
		}

		// Use WASM optimization to get both blocks and pre-filtered entities
		// Cast to any as TS definitions might not be up to date immediately
		let chunkData: any;
		let blocks: IndexedBlocks | undefined;
		let entities: any[] | undefined;

		// Check if the new method exists (it should with nucleation 0.1.116)
		if ((this.schematicWrapper as any).getChunkData) {
			chunkData = (this.schematicWrapper as any).getChunkData(
				chunkX,
				chunkY,
				chunkZ,
				this.chunkDimensions.chunkWidth,
				this.chunkDimensions.chunkHeight,
				this.chunkDimensions.chunkLength
			);
			blocks = chunkData.blocks;
			entities = chunkData.entities;
		}
		const indexedBlocks = source.readChunk(
			[chunkOffset.x, chunkOffset.y, chunkOffset.z],
			[
				this.chunkDimensions.chunkWidth,
				this.chunkDimensions.chunkHeight,
				this.chunkDimensions.chunkLength,
			],
			blocks
		);
		if (!indexedBlocks.length) {
			this.removeChunkObjects(chunkX, chunkY, chunkZ);
			return;
		}
		// Build new chunk objects using the optimized format
		const newChunkObjects = await this.worldMeshBuilder.getChunkMesh(
			{
				blocks: indexedBlocks,
				chunk_x: chunkX,
				chunk_y: chunkY,
				chunk_z: chunkZ,
				apronBlocks: this.readChunkApron(chunkOffset.x, chunkOffset.y, chunkOffset.z, source),
			},
			this,
			bounds,
			entities // Pass pre-filtered entities if available
		);

		// Apply properties to the new objects
		this.applyPropertiesToObjects(newChunkObjects);
		this.removeChunkObjects(chunkX, chunkY, chunkZ);

		newChunkObjects.forEach((obj) => {
			this.group.add(obj);
		});

		// Update the chunk object reference in chunkMeshes map
		this.setChunkObjectsAt(chunkX, chunkY, chunkZ, newChunkObjects);
		this.meshes.push(...(newChunkObjects as THREE.Mesh[]));
	}

	private removeChunkObjects(chunkX: number, chunkY: number, chunkZ: number) {
		const oldChunkObjects = this.getChunkObjectsAt(chunkX, chunkY, chunkZ);
		if (oldChunkObjects) {
			const old = new Set(oldChunkObjects);
			this.meshes = this.meshes.filter((mesh) => !old.has(mesh));
			oldChunkObjects.forEach((obj) => {
				this.group.remove(obj);
				// Dispose of geometries and materials within the object
				obj.traverse((child) => {
					if (child instanceof THREE.Mesh && !(child as any).userData?.gpuBuilt) {
						child.geometry?.dispose();
						if (Array.isArray(child.material)) {
							child.material.forEach((material) => {
								if (!material.userData.registryShared && !material.userData.schematicOwned)
									material.dispose();
							});
						} else {
							if (
								!child.material?.userData.registryShared &&
								!child.material?.userData.schematicOwned
							)
								child.material?.dispose();
						}
					}
				});
			});
			this.chunkMeshes.delete(`${chunkX},${chunkY},${chunkZ}`);
		}
	}

	public containsPosition(position: THREE.Vector3): boolean {
		const { min, max } = this.getFullRenderingBounds();
		const local = this.meshToSchematicPosition(this.group.worldToLocal(position.clone()));
		return (
			local.x >= min[0] &&
			local.x <= max[0] &&
			local.y >= min[1] &&
			local.y <= max[1] &&
			local.z >= min[2] &&
			local.z <= max[2]
		);
	}

	public getSchematicCenter(): THREE.Vector3 {
		const box = this.getTightWorldBox();
		return box.getCenter(new THREE.Vector3());
	}

	/**
	 * Get the world-space bounding box of the schematic's actual block content
	 */
	public getTightWorldBox(cached = false): THREE.Box3 {
		const bounds = this.getMeshTightBounds(cached);
		const box = new THREE.Box3();
		if (bounds) {
			box.min.set(...bounds.min);
			box.max.set(...bounds.max).addScalar(1);
		} else {
			const { size } = this.getGridVolume(cached);
			box.min.set(0, 0, 0);
			box.max.set(...size);
		}

		// Apply the group's transform
		this.group.updateMatrixWorld(true);
		box.applyMatrix4(this.group.matrixWorld);

		return box;
	}

	public centerInScene() {
		const averagePosition = this.getSchematicCenter();
		const newSchematicPosition = new THREE.Vector3(
			this.position.x - averagePosition.x,
			this.position.y - averagePosition.y,
			this.position.z - averagePosition.z
		);
		this.position.copy(newSchematicPosition);
		this.updateTransform();
	}

	public centerInScenePlane() {
		const averagePosition = this.getSchematicCenter();
		const newSchematicPosition = new THREE.Vector3(
			this.position.x - averagePosition.x,
			0,
			this.position.z - averagePosition.z
		);
		this.position.copy(newSchematicPosition);
		this.updateTransform();
	}

	public setPosition(position: THREE.Vector3 | number[]): void {
		if (Array.isArray(position)) {
			this.position = new THREE.Vector3(position[0], position[1], position[2]);
			this.updateTransform();
			return;
		}
		this.position = position;
		this.updateTransform();
	}

	public setRotation(rotation: THREE.Euler | number[]): void {
		if (Array.isArray(rotation)) {
			this.rotation = new THREE.Euler(rotation[0], rotation[1], rotation[2]);
			return;
		}
		this.rotation = rotation;
	}

	public setScale(scale: THREE.Vector3 | number[]): void {
		if (Array.isArray(scale)) {
			this.scale = new THREE.Vector3(scale[0], scale[1], scale[2]);
			return;
		}
		this.scale = scale;
	}

	public getWorldPosition(): THREE.Vector3 {
		return this.group.getWorldPosition(new THREE.Vector3());
	}

	public getBoundingBox(): [number[], number[]] {
		// Get the actual world-space bounds after centering
		this.group.updateMatrixWorld();
		const box = new THREE.Box3().setFromObject(this.group);

		const min = [box.min.x, box.min.y, box.min.z];
		const max = [box.max.x, box.max.y, box.max.z];

		return [min, max];
	}

	// Optimized getAllBlocks method with optional filtering
	public getAllBlocks(filter?: (block: BlockData) => boolean): BlockData[] {
		const blocks: BlockData[] = [];
		const { chunkWidth, chunkHeight, chunkLength } = this.chunkDimensions;
		const include = (
			x: number,
			y: number,
			z: number,
			name: string,
			properties: Record<string, string>
		) => {
			const entries = Object.entries(properties);
			const block: BlockData = {
				x,
				y,
				z,
				name,
				properties,
				chunk_x: Math.floor(x / chunkWidth),
				chunk_y: Math.floor(y / chunkHeight),
				chunk_z: Math.floor(z / chunkLength),
				stateKey: entries.length
					? `${name}[${entries.map(([key, value]) => `${key}=${value}`).join(",")}]`
					: name,
			};
			if (!filter || filter(block)) blocks.push(block);
		};
		const clip = this.layerSourceBounds;
		if (clip || this.hasMultipleRegions()) {
			const source = new SchematicBlocks(this.schematicWrapper);
			const origin = clip?.min ?? [0, 0, 0];
			source.forEachBlock(
				(x, y, z, index) => {
					const entry = source.palette[index];
					const name = entry?.name ?? entry?.Name;
					if (name)
						include(
							x - origin[0],
							y - origin[1],
							z - origin[2],
							name,
							entry.properties ?? entry.Properties ?? {}
						);
				},
				source,
				clip && {
					enabled: true,
					min: new THREE.Vector3(...clip.min),
					max: new THREE.Vector3(...clip.max).addScalar(1),
				}
			);
		} else {
			const { min, max } = this.getFullRenderingBounds();
			for (let x = min[0]; x < max[0]; x++) {
				for (let y = min[1]; y < max[1]; y++) {
					for (let z = min[2]; z < max[2]; z++) {
						const name = this.schematicWrapper.get_block(x, y, z);
						if (!name || name === "minecraft:air") continue;
						let properties = {};
						try {
							properties =
								this.schematicWrapper.get_block_with_properties?.(x, y, z)?.properties || {};
						} catch {
							// Some wrappers don't expose block properties.
						}
						include(x, y, z, name, properties);
					}
				}
			}
		}
		return blocks;
	}

	/**
	 * Creates an object with properties and methods for easily manipulating rendering bounds
	 * Useful for console manipulation and testing
	 * @returns Settings object with properties and methods
	 */
	public createBoundsControls(): any {
		const settings = {
			minX: this.renderingBounds.min.x,
			maxX: this.renderingBounds.max.x,
			minY: this.renderingBounds.min.y,
			maxY: this.renderingBounds.max.y,
			minZ: this.renderingBounds.min.z,
			maxZ: this.renderingBounds.max.z,

			// Apply a specific axis
			applyX: () => {
				const min = this.renderingBounds.min.clone();
				const max = this.renderingBounds.max.clone();
				min.x = settings.minX;
				max.x = settings.maxX;
				this.setRenderingBounds(min, max);
				return `X axis bounds set to [${settings.minX}, ${settings.maxX}]`;
			},

			applyY: () => {
				const min = this.renderingBounds.min.clone();
				const max = this.renderingBounds.max.clone();
				min.y = settings.minY;
				max.y = settings.maxY;
				this.setRenderingBounds(min, max);
				return `Y axis bounds set to [${settings.minY}, ${settings.maxY}]`;
			},

			applyZ: () => {
				const min = this.renderingBounds.min.clone();
				const max = this.renderingBounds.max.clone();
				min.z = settings.minZ;
				max.z = settings.maxZ;
				this.setRenderingBounds(min, max);
				return `Z axis bounds set to [${settings.minZ}, ${settings.maxZ}]`;
			},

			// Apply all axes
			applyAll: () => {
				this.setRenderingBounds(
					[settings.minX, settings.minY, settings.minZ],
					[settings.maxX, settings.maxY, settings.maxZ]
				);
				return `All bounds set to min:[${settings.minX}, ${settings.minY}, ${settings.minZ}], max:[${settings.maxX}, ${settings.maxY}, ${settings.maxZ}]`;
			},

			// Reset to full dimensions
			reset: () => {
				this.resetRenderingBounds();
				settings.syncFromCurrent();
				return "Reset to full rendering bounds";
			},

			// Toggle helper visibility
			toggleHelper: (visible = true) => {
				this.showRenderingBoundsHelper(visible);
				return `Rendering bounds helper ${visible ? "shown" : "hidden"}`;
			},

			// Get current bounds
			getCurrentBounds: () => {
				return {
					min: this.renderingBounds.min.toArray(),
					max: this.renderingBounds.max.toArray(),
				};
			},

			// Sync from current bounds
			syncFromCurrent: () => {
				settings.minX = this.renderingBounds.min.x;
				settings.maxX = this.renderingBounds.max.x;
				settings.minY = this.renderingBounds.min.y;
				settings.maxY = this.renderingBounds.max.y;
				settings.minZ = this.renderingBounds.min.z;
				settings.maxZ = this.renderingBounds.max.z;
				return "Settings synchronized with current bounds";
			},

			// Slice from one side (useful for slider UI)
			sliceX: (value: number) => {
				settings.maxX = value;
				return settings.applyX();
			},

			sliceY: (value: number) => {
				settings.maxY = value;
				return settings.applyY();
			},

			sliceZ: (value: number) => {
				settings.maxZ = value;
				return settings.applyZ();
			},
		};

		return settings;
	}
}

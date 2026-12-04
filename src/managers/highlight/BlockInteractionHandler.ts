// BlockInteractionHandler.ts
import * as THREE from "three";
import { EventEmitter } from "events";
import type { SchematicObject } from "../SchematicObject";
import { SchematicManager } from "../SchematicManager";
import { SimulationManager } from "../SimulationManager";

export class BlockInteractionHandler {
	private eventEmitter: EventEmitter;
	private simulationManager: SimulationManager | null;

	constructor(
		eventEmitter: EventEmitter,
		_schematicManager: SchematicManager,
		simulationManager?: SimulationManager | null
	) {
		this.eventEmitter = eventEmitter;
		this.simulationManager = simulationManager || null;

		this.eventEmitter.on("interactBlock", this.onInteractBlock);
	}

	private onInteractBlock = async (data: {
		interactionPosition: THREE.Vector3;
		schematicObject?: SchematicObject;
	}) => {
		const { interactionPosition, schematicObject } = data;

		// Block interaction event received

		if (!schematicObject) {
			console.warn("  No schematic provided in event.");
			return;
		}

		this.processInteraction(schematicObject, interactionPosition);
	};

	private async processInteraction(
		schematicObject: SchematicObject,
		interactionPosition: THREE.Vector3
	) {
		const state = schematicObject.getBlockState(interactionPosition);
		if (!state) {
			console.warn("  No block found at the interacted position.");
			return;
		}

		const [blockName, properties = ""] = state.replace(/\]$/, "").split("[");

		// Check if the block is interactive
		if (blockName === "minecraft:lever") {
			// If simulation is enabled, use it; otherwise fall back to manual toggle
			if (this.simulationManager && this.simulationManager.isSimulationActive()) {
				this.handleSimulatedInteraction(schematicObject, interactionPosition);
			} else {
				const updated = new Map(
					properties
						.split(",")
						.filter(Boolean)
						.map((entry) => {
							const [key, value] = entry.split("=");
							return [key, value] as const;
						})
				);
				updated.set("powered", String(updated.get("powered") !== "true"));
				const next = [...updated].map(([key, value]) => `${key}=${value}`).join(",");
				await schematicObject.setBlock(interactionPosition, `${blockName}[${next}]`);
			}
		} else {
			console.log(`  ℹ Block ${blockName} is not interactive`);
		}
	}

	private async handleSimulatedInteraction(schematicObject: any, position: THREE.Vector3) {
		if (!this.simulationManager) return;

		// Use simulation to interact with the block - this returns the updated schematic
		const updatedSchematic = await this.simulationManager.interactWithBlock(
			position.x,
			position.y,
			position.z
		);

		if (!updatedSchematic) {
			console.warn("Failed to interact with block in simulation");
			return;
		}

		// Validation to debug "get_all_palettes" error
		if (typeof updatedSchematic.get_all_palettes !== "function") {
			console.warn(
				"Updated schematic missing get_all_palettes function. Available keys:",
				Object.keys(Object.getPrototypeOf(updatedSchematic) || updatedSchematic)
			);
		}

		// Replace the schematic wrapper with the updated one
		schematicObject.schematicWrapper = updatedSchematic;

		// Rebuild the mesh to show the change
		await schematicObject.rebuildMesh();
	}

	dispose() {
		this.eventEmitter.off("interactBlock", this.onInteractBlock);
	}
}

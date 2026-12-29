import * as THREE from "three";
import { EntityHitboxes } from "./EntityHitboxes";
import { EntityPicking } from "./EntityPicking";
import { carryAtlasSampling } from "../cubane/AtlasSampling";
import { hasEntityModel, loadEntityModel, loadEntityModelData } from "../cubane/EntityRenderer";
import { getBlockDisplay } from "../viewer/MaterialItems";
import {
	applyDisplayTransform,
	componentText,
	decodeEntityNbt,
	hitboxHeight,
	isUpsideDown,
	modelName,
	passengerOffset,
	sitsWhenRiding,
	vanillaId,
	vector,
	type EntityRecord,
} from "./EntityData";

interface Assets {
	block(state: string): Promise<THREE.Object3D | null>;
	texture(path: string): Promise<THREE.Texture>;
	item?(id: string): Promise<THREE.Object3D | null>;
}
type Data = Record<string, any>;
const radians = THREE.MathUtils.degToRad;

/**
 * Block textures are sampled without an sRGB decode (gamma is applied once, on output),
 * and the scene's lights are tuned for that. Lit entity textures and colours follow the
 * same rule, or a cow's browns decode to near black beside the grass it stands on. This
 * also matches the game, which multiplies texture, dye and light values as stored.
 */
const LIT_COLOR_SPACE = THREE.NoColorSpace;
/** A colour as stored, like a texel, without the sRGB to linear conversion of `new Color(hex)`. */
const litColor = (hex: number) => new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);
const cartBlocks: Record<string, string> = {
	chest_minecart: "chest",
	hopper_minecart: "hopper",
	furnace_minecart: "furnace",
	tnt_minecart: "tnt",
	command_block_minecart: "command_block",
	spawner_minecart: "spawner",
};
const missiles: Record<string, string> = {
	snowball: "snowball",
	egg: "egg",
	ender_pearl: "ender_pearl",
	eye_of_ender: "ender_eye",
	experience_bottle: "experience_bottle",
	potion: "splash_potion",
	splash_potion: "splash_potion",
	lingering_potion: "lingering_potion",
	fireball: "fire_charge",
	small_fireball: "fire_charge",
	dragon_fireball: "fire_charge",
	firework_rocket: "firework_rocket",
	firework: "firework_rocket",
};

function orientFrame(group: THREE.Group, data: Data) {
	const facing = data.Facing ?? data.facing;
	if (facing === 0 || facing === 1)
		group.rotation.set(facing === 0 ? Math.PI / 2 : -Math.PI / 2, 0, 0);
	else if ([2, 3, 4, 5].includes(facing))
		group.rotation.y = [0, 0, Math.PI, 0, -Math.PI / 2, Math.PI / 2][facing];
}

function poseStand(model: THREE.Object3D, data: Data) {
	model.traverse((part) => {
		if (!part.children.length) return;
		const name = part.name.replace(/_\d+$/, "");
		if ((name.endsWith("_arm") && !data.ShowArms) || (name === "base" && data.NoBasePlate))
			part.visible = false;
		const angles =
			data.Pose?.[
				name
					.split("_")
					.map((s) => s.charAt(0).toUpperCase() + s.slice(1))
					.join("")
			];
		if (vector(angles, 3))
			part.rotation.set(-radians(angles[0]), -radians(angles[1]), radians(angles[2]), "ZYX");
	});
}

function findLimb(root: THREE.Object3D, name: string) {
	let limb: THREE.Object3D | undefined;
	root.traverse((part) => {
		if (!limb && part.children.length && part.name.replace(/_\d+$/, "") === name) limb = part;
	});
	return limb;
}

const limbPattern = /^(left|right)_(leg|pants|shoe|arm|sleeve)$/;

function poseSitting(root: THREE.Object3D) {
	root.traverse((part) => {
		if (!part.children.length) return;
		const limb = limbPattern.exec(part.name.replace(/_\d+$/, ""));
		if (!limb) return;
		const side = limb[1] === "right" ? 1 : -1;
		if (limb[2] === "arm" || limb[2] === "sleeve") part.rotation.set(Math.PI / 5, 0, 0);
		else part.rotation.set(1.4137167, (-side * Math.PI) / 10, side * 0.07853982, "ZYX");
	});
}

/**
 * Dinnerbone and Grumm: as LivingEntityRenderer does after the body yaw, lift by the
 * hitbox height plus 0.1 and turn half a turn around the facing (local Z) axis.
 * Without a known hitbox the model's own height stands in for it.
 */
function flip(root: THREE.Group, height: number | null) {
	if (!root.children.length) return;
	const turned = new THREE.Group();
	turned.name = "upside_down";
	turned.add(...root.children);
	if (height == null) {
		const box = new THREE.Box3().setFromObject(turned, true);
		height = box.isEmpty() ? 0 : Math.max(0, box.max.y);
	}
	turned.position.y = height + 0.1;
	turned.rotation.z = Math.PI;
	root.add(turned);
}

// Geometries and materials are shared within this build only. SchematicObject
// releases them with its terrain. Pack textures remain owned by AssetLoader.
export class SchematicEntities {
	hitboxes?: EntityHitboxes;
	readonly picking = new EntityPicking();
	private models = new Map<string, THREE.Object3D>();
	private sprites = new Map<string, THREE.Mesh>();
	private paintings = new Map<string, THREE.Mesh>();
	private textures = new Set<THREE.Texture>();
	constructor(private assets: Assets) {}
	dispose() {
		this.hitboxes = undefined;
		for (const texture of this.textures) {
			texture.dispose();
			(texture.image as ImageBitmap | undefined)?.close?.();
		}
		this.textures.clear();
		this.packMaps.clear();
		this.variants.clear();
		this.frameParts.clear();
		this.paintings.clear();
		this.models.clear();
		this.sprites.clear();
	}
	private async model(name: string) {
		let template = this.models.get(name);
		if (!template) {
			const scene = await loadEntityModel(name);
			if (!scene) return null;
			scene.traverse((part) => {
				if (!(part instanceof THREE.Mesh)) return;
				const map = part.material.map;
				if (map) {
					map.colorSpace = LIT_COLOR_SPACE;
					map.magFilter = THREE.NearestFilter;
					map.minFilter = THREE.NearestMipmapLinearFilter;
					this.textures.add(map);
				}
			});
			template = scene;
			this.models.set(name, template);
		}
		return template.clone();
	}

	private async item(stack: any, glow = false) {
		const id = vanillaId(stack?.id ?? stack);
		if (!id || id === "air") return null;
		const key = id + ":" + glow;
		const cached = this.sprites.get(key);
		if (cached) return cached.clone();
		const url = getBlockDisplay("minecraft:" + id).iconUrl;
		if (!url?.startsWith("data:image/")) return null;
		const map = await new THREE.TextureLoader().loadAsync(url);
		// A glowing frame's item is unlit, so it shows the icon's own colours: decode them
		// and let the output encode them back. A lit item follows the block textures.
		map.colorSpace = glow ? THREE.SRGBColorSpace : LIT_COLOR_SPACE;
		map.magFilter = THREE.NearestFilter;
		this.textures.add(map);
		const params = { map, side: THREE.DoubleSide, alphaTest: 0.25 };
		const mesh = new THREE.Mesh(
			new THREE.PlaneGeometry(),
			glow ? new THREE.MeshBasicMaterial(params) : new THREE.MeshLambertMaterial(params)
		);
		this.sprites.set(key, mesh);
		return mesh;
	}

	// Fallback for a missing pack or a pack with no frame models.
	private frameParts = new Map<boolean, THREE.Mesh[]>();
	private framePieces(glow: boolean) {
		let parts = this.frameParts.get(glow);
		if (!parts) {
			const wood = new THREE.MeshLambertMaterial({ color: litColor(glow ? 0xffce70 : 0xae7645) });
			const back = new THREE.MeshLambertMaterial({ color: litColor(glow ? 0xd8954c : 0x77432a) });
			const panel = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.75, 1 / 32), back);
			panel.position.z = -1 / 64;
			const horizontal = new THREE.BoxGeometry(0.875, 1 / 16, 1 / 16);
			const vertical = new THREE.BoxGeometry(1 / 16, 0.75, 1 / 16);
			parts = [panel];
			for (const sign of [-1, 1]) {
				const h = new THREE.Mesh(horizontal, wood);
				const v = new THREE.Mesh(vertical, wood);
				h.position.y = v.position.x = (sign * 13) / 32;
				parts.push(h, v);
			}
			this.frameParts.set(glow, parts);
		}
		return parts.map((part) => part.clone());
	}

	private async frame(group: THREE.Group, data: Data, glow: boolean) {
		orientFrame(group, data);
		const stack = data.Item ?? data.item;
		const map = vanillaId(stack?.id ?? stack) === "filled_map";
		if (!data.Invisible) {
			const frame = await this.block({
				Name: glow ? "glow_item_frame" : "item_frame",
				Properties: { map },
			});
			if (frame && (frame.children.length || frame instanceof THREE.Mesh)) {
				// Frame models face north and occupy z=15..16. The entity faces
				// local +Z and is anchored at the middle of that one-pixel depth.
				frame.rotation.y = Math.PI;
				frame.position.z = 15 / 32;
				group.add(frame);
			} else group.add(...this.framePieces(glow));
		}
		const model = map ? null : await this.itemModel(stack);
		if (model) {
			const holder = new THREE.Group();
			holder.add(model);
			holder.scale.setScalar(0.5);
			holder.rotation.set(0, Math.PI, (-(data.ItemRotation ?? 0) * Math.PI) / 4, "ZYX");
			holder.position.z = data.Invisible ? -1 / 32 : 1 / 32;
			group.add(holder);
			return;
		}
		const icon = await this.item(stack, glow);
		if (icon) {
			icon.scale.setScalar(map ? 1 : 0.5);
			icon.position.z = 0.04;
			icon.rotation.z = (-(data.ItemRotation ?? 0) * Math.PI) / (map ? 2 : 4);
			group.add(icon);
		}
	}

	private async block(state: any) {
		const id = vanillaId(state?.Name ?? state);
		if (!id || id === "air") return null;
		const props = Object.entries(state?.Properties ?? {})
			.filter(([k, v]) => /^\w+$/.test(k) && /^\w+$/.test(String(v)))
			.map(([k, v]) => k + "=" + v);
		const key = "minecraft:" + id + (props.length ? "[" + props.join(",") + "]" : "");
		return this.ownModel(key, () => this.assets.block(key));
	}

	private async itemModel(stack: any) {
		const id = vanillaId(stack?.id ?? stack);
		if (!id || id === "air" || !this.assets.item) return null;
		return this.ownModel("item:" + id, () => this.assets.item!(id));
	}

	private async ownModel(key: string, load: () => Promise<THREE.Object3D | null>) {
		const cached = this.models.get(key);
		if (cached) return cached.clone();
		const source = await load();
		if (!source) return null;
		const model = source.clone();
		const cloneMaterial = (material: THREE.Material) => {
			const copy = material.clone();
			carryAtlasSampling(material, copy);
			return copy;
		};
		model.traverse((child) => {
			if (!(child instanceof THREE.Mesh)) return;
			child.geometry = child.geometry.clone();
			child.material = Array.isArray(child.material)
				? child.material.map(cloneMaterial)
				: cloneMaterial(child.material);
		});
		this.models.set(key, model);
		return model.clone();
	}

	private label(data: Data) {
		let text = data.text;
		if (typeof text === "string") {
			try {
				text = JSON.parse(text);
			} catch {
				/* Plain text */
			}
		}
		const lines = componentText(text).slice(0, 4096).split("\n").slice(0, 64);
		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d")!;
		ctx.font = "32px monospace";
		canvas.width = Math.min(
			4096,
			Math.ceil(Math.max(...lines.map((line) => ctx.measureText(line).width))) + 8
		);
		canvas.height = lines.length * 40;
		ctx.font = "32px monospace";
		ctx.textAlign = "center";
		ctx.fillStyle = "rgba(0,0,0,.25)";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.fillStyle = "white";
		lines.forEach((line, i) => ctx.fillText(line, canvas.width / 2, 32 + i * 40));
		const map = new THREE.CanvasTexture(canvas);
		this.textures.add(map);
		const mesh = new THREE.Mesh(
			new THREE.PlaneGeometry(canvas.width / 160, canvas.height / 160),
			new THREE.MeshBasicMaterial({ map, transparent: true, side: THREE.DoubleSide })
		);
		mesh.position.y = canvas.height / 320;
		return mesh;
	}

	private packMaps = new Map<string, THREE.Texture>();
	private async skin(model: THREE.Object3D, path: string) {
		let map = this.packMaps.get(path);
		if (!map) {
			map = (await this.assets.texture("entity/" + path)).clone();
			map.flipY = false;
			map.colorSpace = LIT_COLOR_SPACE;
			map.needsUpdate = true;
			this.packMaps.set(path, map);
			this.textures.add(map);
		}
		model.traverse((part) => {
			if (!(part instanceof THREE.Mesh)) return;
			part.material = this.variant(part.material, "skin:" + path, (m) => (m.map = map));
		});
	}

	// One copy per (template material, change) keeps every reskinned or dyed entity on
	// the same material as its siblings, so their parts can be drawn instanced.
	private variants = new Map<THREE.Material, Map<string, THREE.Material>>();
	private variant<M extends THREE.Material>(source: M, key: string, change: (copy: M) => void): M {
		let byKey = this.variants.get(source);
		if (!byKey) this.variants.set(source, (byKey = new Map()));
		let copy = byKey.get(key) as M | undefined;
		if (!copy) {
			copy = source.clone() as M;
			change(copy);
			byKey.set(key, copy);
		}
		return copy;
	}

	private async equipment(body: THREE.Object3D, data: Data) {
		const equipment = data.equipment ?? {};
		const armor = data.ArmorItems ?? [];
		const hands = data.HandItems ?? [];
		const pieces = [
			["feet", ["left_shoe", "right_shoe"]],
			["legs", ["waist", "left_leg", "right_leg"]],
			["chest", ["body", "left_arm", "right_arm"]],
			["head", ["head"]],
		] as const;
		for (const [i, [slot, parts]] of pieces.entries()) {
			const stack = equipment[slot] ?? armor[i];
			const id = vanillaId(stack?.id);
			if (!id) continue;
			const match =
				/^(diamond|golden|iron|leather|chainmail|copper|netherite|turtle)_(boots|leggings|chestplate|helmet)$/.exec(
					id
				);
			if (!match) {
				if (slot === "head") {
					const hat = await this.item(stack);
					if (hat) {
						hat.position.y = 1.8;
						hat.scale.setScalar(0.65);
						body.add(hat);
					}
				}
				continue;
			}
			const leggings = slot === "legs";
			const gear = await this.model(leggings ? "armor_layer_2" : "armor_layer_1");
			if (!gear) continue;
			const material =
				match[1] === "golden" ? "gold" : match[1] === "turtle" ? "turtle_scute" : match[1];
			await this.skin(
				gear,
				"equipment/" + (leggings ? "humanoid_leggings/" : "humanoid/") + material
			);
			gear.traverse((node) => {
				if (!node.children.length || !node.name || node === gear) return;
				const name = node.name.replace(/_\d+$/, "");
				if (!pieces.some(([, names]) => names.some((p) => p === name))) return;
				node.visible = parts.some((p) => p === name);
				const limb = body.getObjectByName(name);
				if (limb) node.quaternion.copy(limb.quaternion);
			});
			body.add(gear);
		}
		for (const [i, slot] of ["mainhand", "offhand"].entries()) {
			const item = await this.item(equipment[slot] ?? hands[i]);
			if (!item) continue;
			item.scale.setScalar(0.65);
			item.position.set((i === 0 ? 1 : -1) * 0.38, 0.85, -0.32);
			item.rotation.z = i === 0 ? -0.6 : 0.6;
			body.add(item);
			findLimb(body, i === 0 ? "right_arm" : "left_arm")?.attach(item);
		}
	}

	private nautilus(zombie: boolean) {
		const model = new THREE.Group();
		const shell = new THREE.MeshLambertMaterial({ color: litColor(zombie ? 0x659e86 : 0xe4c09a) });
		const flesh = new THREE.MeshLambertMaterial({ color: litColor(zombie ? 0x416452 : 0xdd825e) });
		const eye = new THREE.MeshLambertMaterial({ color: litColor(0x151412) });
		const box = (
			material: THREE.Material,
			w: number,
			h: number,
			d: number,
			x: number,
			y: number,
			z: number
		) => {
			const part = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
			part.position.set(x, y, z);
			model.add(part);
		};
		box(shell, 0.8, 0.8, 0.85, 0, 0.55, -0.1);
		box(flesh, 0.7, 0.5, 0.45, 0, 0.36, 0.38);
		for (const side of [-1, 1]) box(eye, 0.08, 0.12, 0.08, side * 0.28, 0.44, 0.6);
		for (let i = -2; i <= 2; i++) box(flesh, 0.08, 0.09, 0.4, i * 0.13, 0.18, 0.69);
		return model;
	}

	private async visual(group: THREE.Group, id: string, data: Data) {
		const frame = id === "item_frame" || id === "glow_item_frame";
		if (frame) return this.frame(group, data, id === "glow_item_frame");
		if (data.Invisible) {
			if (data.equipment || data.ArmorItems || data.HandItems) {
				const rig = new THREE.Group();
				rig.rotation.y = Math.PI;
				await this.equipment(rig, data);
				group.add(rig);
			}
			return;
		}
		if (id === "painting") {
			orientFrame(group, data);
			const variant = vanillaId(data.variant ?? data.Motive?.toLowerCase());
			if (!variant) return;
			let painting = this.paintings.get(variant);
			if (!painting) {
				const map = await this.assets.texture("painting/" + variant);
				painting = new THREE.Mesh(
					new THREE.PlaneGeometry(
						(map.image as HTMLImageElement).width / 16,
						(map.image as HTMLImageElement).height / 16
					),
					new THREE.MeshLambertMaterial({ map, side: THREE.DoubleSide })
				);
				this.paintings.set(variant, painting);
			}
			group.add(painting.clone());
			return;
		}
		if (["block_display", "item_display", "text_display"].includes(id)) {
			const display = new THREE.Group();
			applyDisplayTransform(display, data.transformation);
			const content =
				id === "block_display"
					? await this.block(data.block_state)
					: id === "item_display"
						? await this.item(data.item)
						: this.label(data);
			if (content) {
				if (id === "block_display") content.position.addScalar(0.5);
				display.add(content);
				group.add(display);
			}
			return;
		}
		if (id === "item" || Object.prototype.hasOwnProperty.call(missiles, id)) {
			const sprite = await this.item(data.Item ?? data.item ?? missiles[id]);
			if (sprite) {
				sprite.scale.setScalar(0.5);
				sprite.position.y = id === "item" ? 0.25 : 0;
				group.add(sprite);
			}
			return;
		}
		if (id === "falling_block" || id === "tnt" || id === "copper_golem") {
			const block = await this.block(
				id === "falling_block" ? data.BlockState : id === "tnt" ? "tnt" : "copper_golem_statue"
			);
			if (block) {
				block.position.y += 0.5;
				group.add(block);
			}
			return;
		}
		if (id === "fishing_bobber") {
			for (const sign of [-1, 1]) {
				const half = new THREE.Mesh(
					new THREE.BoxGeometry(0.2, 0.1, 0.2),
					new THREE.MeshLambertMaterial({ color: litColor(sign === 1 ? 0xef3333 : 0xffffff) })
				);
				half.position.y = sign * 0.05;
				group.add(half);
			}
			return;
		}
		if (id === "lightning_bolt") {
			const material = new THREE.MeshBasicMaterial({
				color: 0xe1eaff,
				transparent: true,
				opacity: 0.8,
			});
			let last = new THREE.Vector3();
			for (let i = 1; i <= 8; i++) {
				const next = new THREE.Vector3(Math.sin(i * 16) * 1.6, i * 3, Math.cos(i * 23) * 1.6);
				const segment = new THREE.Mesh(
					new THREE.CylinderGeometry(0.065, 0.1, last.distanceTo(next), 5),
					material
				);
				segment.position.lerpVectors(last, next, 0.5);
				segment.quaternion.setFromUnitVectors(
					new THREE.Vector3(0, 1, 0),
					next.clone().sub(last).normalize()
				);
				group.add(segment);
				last = next;
			}
			return;
		}
		if (id === "experience_orb") {
			group.add(
				new THREE.Mesh(
					new THREE.SphereGeometry(0.125, 8, 6),
					new THREE.MeshBasicMaterial({ color: 0xafff37 })
				)
			);
			return;
		}
		if (id === "nautilus" || id === "zombie_nautilus") {
			group.add(this.nautilus(id === "zombie_nautilus"));
			return;
		}
		const name = modelName(id, data);
		const body = await this.model(name);
		if (!body) return;
		body.rotation.y = Math.PI;
		if (id === "armor_stand") poseStand(body, data);
		if (id === "happy_ghast" && data.Age < 0) body.scale.setScalar(0.25);
		if (id === "slime" || id === "magma_cube")
			body.scale.setScalar(1 + Math.max(0, Number(data.Size) || 0));
		if (id === "phantom") body.scale.setScalar(1 + Math.max(0, Number(data.Size) || 0) * 0.15);
		group.add(body);
		const variant = vanillaId(data.variant ?? data.Type);
		let skin = "";
		switch (id) {
			case "happy_ghast":
				skin = "ghast/happy_ghast";
				break;
			case "parched":
				skin = "skeleton/parched";
				break;
			case "camel_husk":
				skin = "camel/camel_husk";
				break;
			case "frostbite":
				skin = "zombie/frostbite";
				break;
			case "sulfur_cube":
				skin = "sulfur_cube/sulfur_cube_inner";
				break;
			case "fox":
				if (variant === "snow") skin = "fox/fox_snow";
				break;
			case "cat":
				if (variant) skin = "cat/cat_" + variant;
				break;
			case "frog":
				if (variant) skin = "frog/frog_" + variant;
				break;
			case "horse":
				if (Number.isInteger(data.Variant))
					skin =
						"horse/horse_" +
						(["white", "creamy", "chestnut", "brown", "black", "gray", "darkbrown"][
							data.Variant & 255
						] ?? "white");
				break;
		}
		if (skin) await this.skin(body, skin);
		if (data.equipment || data.ArmorItems || data.HandItems) await this.equipment(body, data);
		if (id === "villager" || id === "zombie_villager") {
			const info = data.VillagerData ?? data.villager_data;
			for (const field of ["type", "profession"]) {
				const value = vanillaId(info?.[field]);
				if (!value || value === "none") continue;
				const layer = await this.model(name);
				if (!layer) continue;
				await this.skin(layer, id + "/" + field + "/" + value);
				layer.scale.setScalar(field === "type" ? 1.001 : 1.002);
				body.add(layer);
			}
		}

		const layers: string[] = [];
		if (id === "sheep" && !data.Sheared) layers.push(name + "_wool");
		if (data.Saddle || data.saddle) layers.push(name + "_saddle");
		if (id === "slime" || id === "stray" || id === "drowned" || id === "bogged")
			layers.push(name + "_outer");
		if (id === "creeper" && data.powered) layers.push("creeper_charge");
		for (const layer of layers) {
			if (!hasEntityModel(layer)) continue;
			const part = await this.model(layer);
			if (part) {
				if (id === "sheep" && Number.isInteger(data.Color)) {
					const dyes = [
						0xf9fffe, 0xf9801d, 0xc74ebd, 0x3ab3da, 0xfed83d, 0x80c71f, 0xf38baa, 0x474f52,
						0x9d9d97, 0x169c9c, 0x8932b8, 0x3c44aa, 0x835432, 0x5e7c16, 0xb02e26, 0x1d1d21,
					];
					const dye = dyes[data.Color & 15];
					part.traverse((mesh) => {
						if (mesh instanceof THREE.Mesh)
							mesh.material = this.variant(mesh.material, "dye:" + dye, (m) =>
								m.color.setHex(dye, THREE.LinearSRGBColorSpace)
							);
					});
				}
				body.add(part);
			}
		}
		if (Object.prototype.hasOwnProperty.call(cartBlocks, id) || data.CustomDisplayTile) {
			const cargo = await this.block(data.DisplayState ?? cartBlocks[id]);
			if (cargo) {
				cargo.scale.multiplyScalar(0.75);
				cargo.position.y += (data.DisplayOffset ?? 6) / 16 + 0.375;
				group.add(cargo);
			}
		}
	}

	private async entity(id: string, data: Data, depth = 0, riding = false): Promise<THREE.Group> {
		const root = new THREE.Group();
		root.name = "entity:" + id;
		root.userData.entityId = "minecraft:" + id;
		this.picking.register(root, data);
		const [yaw, pitch] = vector(data.Rotation, 2) ? data.Rotation : [0, 0];
		root.rotation.set(radians(pitch), -radians(yaw), 0, "YXZ");
		await this.visual(root, id, data);
		if (riding && sitsWhenRiding(id)) poseSitting(root);
		if (isUpsideDown(id, data)) flip(root, hitboxHeight(id, data));
		if (depth < 16 && Array.isArray(data.Passengers)) {
			const height = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).y;
			const count = data.Passengers.length;
			for (const [index, rider] of data.Passengers.entries()) {
				const riderId = vanillaId(rider.id);
				const passenger = await this.entity(riderId, rider, depth + 1, true);
				const seat = passengerOffset(id, data, riderId, rider, index, count);
				passenger.position.set(
					0,
					seat?.y ?? height * 0.75,
					seat?.z ?? (index - (count - 1) / 2) * 0.65
				);
				passenger.rotation.y -= root.rotation.y;
				root.add(passenger);
			}
		}
		return root;
	}

	async build(
		records: EntityRecord[],
		bounds: { enabled?: boolean; min: THREE.Vector3; max: THREE.Vector3 },
		cancelled: () => boolean
	) {
		const placed: { id: string; data: Data; position: THREE.Vector3 }[] = [];
		for (const record of records) {
			const id = vanillaId(record?.id);
			if (!id || !vector(record.position, 3)) continue;
			const position = new THREE.Vector3().fromArray(record.position);
			if (
				bounds.enabled &&
				position
					.toArray()
					.some((n, i) => n < bounds.min.getComponent(i) || n >= bounds.max.getComponent(i))
			)
				continue;
			try {
				placed.push({ id, data: decodeEntityNbt(record.nbt), position });
			} catch (error) {
				console.warn("Failed to read entity", id, error);
			}
		}
		// Start every model download at once; the build below then awaits them in order.
		const wanted = new Set<string>();
		for (const { id, data } of placed) modelsFor(id, data, wanted);
		for (const name of wanted) loadEntityModelData(name)?.catch(() => {});

		const result: THREE.Group[] = [];
		const hitboxes = new EntityHitboxes(placed.length);
		for (const { id, data, position } of placed) {
			if (cancelled()) break;
			try {
				const root = await this.entity(id, data);
				// Minecraft measures from block corners. Mesh cells are centered on integers.
				root.position.copy(position).addScalar(-0.5);
				hitboxes.add(root, id, data, (part, box) => this.picking.setHitbox(part, box));
				if (!root.children.length) continue;
				this.picking.place(root);
				result.push(root);
			} catch (error) {
				console.warn("Failed to render entity", id, error);
			}
		}
		this.hitboxes = hitboxes;
		return result;
	}
}

/** Models an entity will most likely ask for, so they can be fetched together up front. */
export function modelsFor(id: string, data: Data, out = new Set<string>(), depth = 0) {
	const name = modelName(id, data);
	for (const candidate of [
		name,
		name + "_wool",
		name + "_saddle",
		name + "_outer",
		id === "creeper" && data.powered ? "creeper_charge" : "",
	])
		if (candidate && hasEntityModel(candidate)) out.add(candidate);
	if (data.equipment || data.ArmorItems) out.add("armor_layer_1").add("armor_layer_2");
	if (depth < 16 && Array.isArray(data.Passengers))
		for (const rider of data.Passengers) {
			const riderId = vanillaId(rider?.id);
			if (riderId) modelsFor(riderId, rider, out, depth + 1);
		}
	return out;
}

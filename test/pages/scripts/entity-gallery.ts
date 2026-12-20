import * as THREE from "three";
import { createSchematicViewer } from "../../../src/viewer";
import { lineup } from "./entity-lineup";
import entries from "./entity-gallery.json";

const el = (id: string) => document.getElementById(id)!;
const search = el("search") as HTMLInputElement;
const pick = el("pick") as HTMLSelectElement;
const viewer = createSchematicViewer(el("mount"), {
	mode: "cpu",
	vanillaPackUrl: import.meta.env.PROD ? "./pack-core.zip" : "./pack.zip",
	vanillaPackAssetsUrl: import.meta.env.PROD ? "./pack-assets/" : undefined,
	grid: false,
	navCube: false,
	background: 0x172229,
	// The gallery shows and frames one entity at a time, so it needs one object per entity.
	rendererOptions: { instanceEntities: false },
});
const label = (i: number) =>
	entries[i].label ?? entries[i].id.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
let index = -1;
let entities: THREE.Object3D[] = [];
let visible: number[] = [];
function show(i: number) {
	if (!entities.length) return;
	index = i;
	const root = entities[i];
	entities.forEach((m) => (m.visible = i === -1 || m === root));
	const r = viewer.raw!;
	if (!root) viewer.resetView();
	else {
		const cm = r.cameraManager;
		const camera = cm.activeCamera.camera as THREE.PerspectiveCamera;
		const controls = cm.controls.get(cm.activeControlKey) as any;
		const box = new THREE.Box3().setFromObject(root, true);
		const target = box.getCenter(new THREE.Vector3());
		const radius = Math.max(0.18, box.getSize(new THREE.Vector3()).length() / 2);
		const distance =
			(radius * 1.28) /
			Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) /
			Math.min(camera.aspect, 1);
		controls.minDistance = 0.05;
		controls.target.copy(target);
		camera.position
			.copy(target)
			.addScaledVector(new THREE.Vector3(0.46, 0.29, 1).normalize(), distance);
		camera.lookAt(target);
		controls.update();
	}
	r.invalidate();
	el("name").textContent = root ? label(i) : "All entities";
	el("id").textContent = root ? "minecraft:" + entries[i].id : entities.length + " examples";
	el("all").classList.toggle("active", !root);
	for (const btn of el("list").querySelectorAll("button"))
		btn.classList.toggle("active", Number(btn.dataset.index) === i);
	el("list").querySelector(".active")?.scrollIntoView({ block: "nearest" });
	pick.value = String(i);
	history.replaceState(null, "", root ? "#" + i : "#all");
}
function list() {
	const q = search.value.toLowerCase().trim().replaceAll("_", " ");
	visible = entries
		.map((_, i) => i)
		.filter((i) => (label(i) + " " + entries[i].section).toLowerCase().includes(q));
	el("list").replaceChildren();
	pick.replaceChildren(new Option("All entities", "-1"));
	let section = "";
	for (const i of visible) {
		if (entries[i].section !== section) {
			section = entries[i].section;
			const header = document.createElement("h3");
			header.textContent = section;
			el("list").append(header);
		}
		const btn = document.createElement("button");
		btn.dataset.index = String(i);
		btn.textContent = label(i);
		btn.onclick = () => show(i);
		btn.classList.toggle("active", i === index);
		el("list").append(btn);
		pick.add(new Option(label(i), String(i)));
	}
	if (!visible.length) el("list").textContent = "No matching entities";
	pick.value = String(index);
}
function step(direction: number) {
	if (!visible.length) return;
	const pos = visible.indexOf(index);
	show(
		visible[
			pos < 0
				? direction > 0
					? 0
					: visible.length - 1
				: (pos + direction + visible.length) % visible.length
		]
	);
}
search.oninput = () => {
	list();
	if (visible.length && search.value) show(visible[0]);
};
pick.onchange = () => show(Number(pick.value));
el("all").onclick = () => {
	search.value = "";
	list();
	show(-1);
};
el("prev").onclick = () => step(-1);
el("next").onclick = () => step(1);
window.addEventListener("keydown", (e) => {
	if (!poster.hidden || e.target === search || e.target === pick) return;
	if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
		e.preventDefault();
		step(e.key === "ArrowRight" ? 1 : -1);
	}
});
const poster = el("poster");
let timer = 0;
function tools() {
	poster.classList.add("tools");
	clearTimeout(timer);
	timer = window.setTimeout(() => poster.classList.remove("tools"), 2000);
}
function screenshot(row = false) {
	if (!entities.length) return;
	const canvas = lineup(entities, row);
	poster.querySelector("canvas")?.remove();
	poster.prepend(canvas);
	poster.hidden = false;
	poster.classList.toggle("row", row);
	poster.scrollLeft = 0;
	el("layout").textContent = row ? "All rows" : "Single row";
	history.replaceState(null, "", row ? "#row" : "#lineup");
	tools();
}
poster.onpointermove = tools;
poster.onclick = tools;
el("teaser").onclick = () => screenshot();
el("layout").onclick = () => screenshot(!poster.classList.contains("row"));
el("back").onclick = () => {
	poster.hidden = true;
	show(index);
};
el("save").onclick = () =>
	poster.querySelector("canvas")?.toBlob((blob) => {
		if (!blob) return;
		const link = document.createElement("a");
		link.download = poster.classList.contains("row") ? "entity-row.png" : "entity-lineup.png";
		link.href = URL.createObjectURL(blob);
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 10000);
	});
window.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && !poster.hidden) el("back").click();
});
async function start() {
	await viewer.init();
	await viewer.load("./schematics/entity-gallery.litematic");
	const group = viewer.raw!.schematicManager.getAllSchematics()[0].group;
	const models = group.children.filter((o) => o.userData.entityId);
	const positions = new Map(models.map((m) => [m.position.x + "," + m.position.z, m]));
	const missing = entries.filter((e) => !positions.has(e.x + "," + e.z));
	if (missing.length) throw new Error("Missing models: " + missing.map((e) => e.id).join(", "));
	entities = entries.map((e) => positions.get(e.x + "," + e.z)!);
	el("loading").hidden = true;
	el("dock").hidden = false;
	el("count").textContent = entities.length + " examples · Minecraft 26.4";
	list();
	const hash = location.hash.slice(1);
	show(
		hash === "all"
			? -1
			: hash && entries[Number(hash)]
				? Number(hash)
				: entries.findIndex((e) => e.id === "creeper")
	);
	if (hash === "lineup" || hash === "row") screenshot(hash === "row");
}
start().catch((error) => {
	el("loading").hidden = false;
	el("loading").textContent = String(error);
	console.error(error);
});

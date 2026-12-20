import * as THREE from "three";

// The gallery keeps true scale. For the poster, fit each model to its own space
// so projectiles remain legible alongside the dragon and giant.
export function lineup(entities: THREE.Object3D[], singleRow: boolean) {
	const scene = new THREE.Scene();
	scene.background = new THREE.Color(0x172435);
	const renderer = new THREE.WebGLRenderer({
		antialias: true,
		alpha: false,
		preserveDrawingBuffer: true,
	});
	const output = document.createElement("canvas");
	const context = output.getContext("2d")!;
	const columns = singleRow ? entities.length : 18;
	const rows = Math.ceil(entities.length / columns);
	const unit = singleRow ? 160 : 210;
	output.width = singleRow ? columns * unit + 80 : 3840;
	output.height = singleRow ? 216 : 2160;
	const width = output.width / unit,
		height = output.height / unit;
	const camera = new THREE.OrthographicCamera(
		-width / 2,
		width / 2,
		height / 2,
		-height / 2,
		0.01,
		120
	);
	camera.position.z = 55;
	const sky = new THREE.HemisphereLight(0xe7f4ff, 0xe4cdbb, 1.85);
	const key = new THREE.DirectionalLight(0xffedce, 2.45);
	key.position.set(-5, 9, 5);
	const rim = new THREE.DirectionalLight(0x92e4ff, 2.6);
	rim.position.set(3, 5, -4);
	scene.add(key, rim, sky);
	const pad = document.createElement("canvas");
	pad.width = pad.height = 128;
	const ctx = pad.getContext("2d")!;
	const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
	gradient.addColorStop(0, "rgba(0,0,0,.85)");
	gradient.addColorStop(0.5, "rgba(0,0,0,.43)");
	gradient.addColorStop(1, "rgba(0,0,0,0)");
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, 128, 128);
	const shadowMap = new THREE.CanvasTexture(pad);
	const shadowMat = new THREE.MeshBasicMaterial({
		map: shadowMap,
		transparent: true,
		depthWrite: false,
	});
	const plane = new THREE.PlaneGeometry();
	const deck = new THREE.MeshStandardMaterial({ color: 0x33475a, roughness: 1 });
	const lip = new THREE.MeshStandardMaterial({ color: 0x1c2c3b });
	const step = singleRow ? 1.2 : 1.115;
	const ordered = entities.slice();
	// Distribute the two long runs of boat types and projectiles across the rows.
	if (!singleRow)
		ordered.sort(
			(a, b) =>
				((entities.indexOf(a) * 37) % entities.length) -
				((entities.indexOf(b) * 37) % entities.length)
		);
	for (let row = 0; row < rows; row++) {
		const y = ((rows - 1) / 2 - row) * step - 0.43;
		const z = row * 3;
		const surface = new THREE.Mesh(plane, deck);
		surface.scale.set(width, 0.78, 1);
		surface.rotation.x = -Math.PI / 2 + 0.34;
		surface.position.set(0, y, z);
		const edge = new THREE.Mesh(plane, lip);
		edge.scale.set(width, 0.84, 1);
		edge.position.set(0, y - 0.55, z + 0.37);
		scene.add(surface, edge);
		const n = Math.min(columns, ordered.length - row * columns);
		for (let col = 0; col < n; col++) {
			const source = ordered[row * columns + col];
			const model = source.clone();
			model.visible = true;
			model.position.set(0, 0, 0);
			const pivot = new THREE.Group();
			pivot.add(model);
			pivot.rotation.set(0.22, (col < n / 2 ? 1 : -1) * 0.4, 0, "XYZ");
			const bounds = new THREE.Box3().setFromObject(pivot, true);
			const size = bounds.getSize(new THREE.Vector3());
			const scale = Math.min(0.9 / size.x, 0.91 / size.y, 1.45 / size.z);
			if (!Number.isFinite(scale)) throw Error("No geometry for " + source.name);
			const x = col - (n - 1) / 2;
			const center = bounds.getCenter(new THREE.Vector3());
			pivot.scale.setScalar(scale);
			pivot.position.set(
				x - center.x * scale,
				y - bounds.min.y * scale + 0.025,
				z + 0.86 - center.z * scale
			);
			const shade = new THREE.Mesh(plane, shadowMat);
			shade.position.set(x, y + 0.015, z + 0.04);
			shade.scale.set(Math.max(0.32, size.x * scale * 1.18), 0.18, 1);
			scene.add(pivot, shade);
		}
	}
	// Tile the panorama so it also works on GPUs with smaller texture limits.
	for (let left = 0; left < output.width; left += 3840) {
		const w = Math.min(3840, output.width - left);
		camera.setViewOffset(output.width, output.height, left, 0, w, output.height);
		renderer.setSize(w, output.height, false);
		renderer.render(scene, camera);
		context.drawImage(renderer.domElement, left, 0);
	}
	plane.dispose();
	deck.dispose();
	lip.dispose();
	shadowMap.dispose();
	shadowMat.dispose();
	renderer.dispose();
	renderer.forceContextLoss();
	return output;
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Vector3 } from "three";
import { NavCube } from "./NavCube";

describe("NavCube pointer gestures", () => {
	let container: HTMLDivElement;
	let cube: NavCube;
	let face: HTMLDivElement;
	const dragOrbit = vi.fn();
	const lookFrom = vi.fn();

	const pointer = (type: string, clientX: number, clientY = 0) =>
		face.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				pointerId: 1,
				button: 0,
				clientX,
				clientY,
			})
		);

	const click = () => face.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

	beforeEach(() => {
		container = document.createElement("div");
		document.body.append(container);
		cube = new NavCube(container, { dragOrbit, lookFrom, home: vi.fn() });
		face = cube.element.querySelector<HTMLDivElement>(".face")!;
	});

	afterEach(() => {
		cube.dispose();
		container.remove();
		vi.clearAllMocks();
	});

	it("still selects a face on click with small pointer jitter", () => {
		pointer("pointerdown", 2);
		pointer("pointermove", 3);
		pointer("pointerup", 3);
		click();

		expect(dragOrbit).not.toHaveBeenCalled();
		expect(lookFrom).toHaveBeenCalledExactlyOnceWith(new Vector3(0, 1, 0));
	});

	it("orbits on drag without turning the release into a face click", () => {
		pointer("pointerdown", 2);
		pointer("pointermove", 12);
		pointer("pointermove", 14, -2);
		pointer("pointerup", 14, -2);
		click();

		expect(dragOrbit.mock.calls).toEqual([
			[10, 0],
			[2, -2],
		]);
		expect(lookFrom).not.toHaveBeenCalled();
	});
});

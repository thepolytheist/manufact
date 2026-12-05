import { gridSize } from '@manufact/layouts';
import { describe, expect, it } from 'vitest';
import { sceneConfig } from './scene';

describe('sceneConfig', () => {
	it('places the camera above the floor', () => {
		const { camera } = sceneConfig(gridSize('small'));
		expect(camera[1]).toBeGreaterThan(0);
	});

	it('pulls the camera back for bigger floors', () => {
		const small = sceneConfig(gridSize('small')).camera[2];
		const large = sceneConfig(gridSize('large')).camera[2];
		expect(large).toBeGreaterThan(small);
	});
});

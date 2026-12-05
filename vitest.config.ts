import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		projects: ['packages/*', 'apps/*', 'tools/*', { test: { name: 'repo', include: ['test/**/*.test.ts'] } }]
	}
});

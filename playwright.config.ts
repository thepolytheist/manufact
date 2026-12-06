import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against the production build, served by `vite preview`. `pnpm e2e` builds
 * first. Chromium renders WebGL in software (SwiftShader), so no GPU is needed.
 */
export default defineConfig({
	testDir: 'e2e',
	timeout: 60_000,
	retries: process.env.CI ? 1 : 0,
	forbidOnly: Boolean(process.env.CI),
	reporter: 'list',
	use: { baseURL: 'http://localhost:4173', trace: 'off' },
	webServer: {
		command: 'pnpm --filter @manufact/web preview --port 4173 --strictPort',
		url: 'http://localhost:4173',
		reuseExistingServer: !process.env.CI,
		timeout: 60_000
	},
	projects: [
		{
			name: 'chromium',
			use: {
				...devices['Desktop Chrome'],
				launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }
			}
		}
	]
});

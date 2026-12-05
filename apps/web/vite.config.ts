import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// VITE_BASE is set to /manufact/ for the GitHub Pages build; local dev serves from /.
export default defineConfig({
	base: process.env.VITE_BASE ?? '/',
	plugins: [react()],
	// three.js alone is ~700 kB minified; revisit with code splitting when the UI grows (M4).
	build: { chunkSizeWarningLimit: 1500 }
});

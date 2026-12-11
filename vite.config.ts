import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Relative asset paths, so the build works at any sub-path
  // (e.g. https://<user>.github.io/jaap-counter/) as well as at the root.
  base: './',
})

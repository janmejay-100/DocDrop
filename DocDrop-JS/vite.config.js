import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
export default defineConfig({
    plugins: [react()],
    build: {
        outDir: 'dist',
        rollupOptions: {
            input: {
                popup: resolve(__dirname, 'src/popup/index.html'),
                dashboard: resolve(__dirname, 'src/dashboard/index.html'),
                sidebar: resolve(__dirname, 'src/sidebar/index.html'),
                background: resolve(__dirname, 'src/background/service-worker.js'),
                content: resolve(__dirname, 'src/content/content.js'),
            },
            output: {
                entryFileNames: (chunkInfo) => {
                    if (chunkInfo.name === 'background') {
                        return 'background/service-worker.js';
                    }
                    if (chunkInfo.name === 'content') {
                        return 'content/content.js';
                    }
                    return 'assets/[name]-[hash].js';
                },
                chunkFileNames: 'assets/[name]-[hash].js',
                assetFileNames: 'assets/[name]-[hash].[ext]'
            }
        }
    },
    resolve: {
        alias: {
            '@': resolve(__dirname, 'src')
        }
    }
});

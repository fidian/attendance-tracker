import { defineConfig } from 'vitest/config';

/**
 * Tests that need the Realtime Database emulator: the security rules, and
 * the services writing through the real SDK. `npm run test:emulator` starts
 * the emulator around them; `npm test` leaves them out.
 */
export default defineConfig({
    test: {
        environment: 'node',
        include: ['firebase/**/*.test.ts', 'src/**/*.emulator.test.ts'],
        // One emulator, one database: files must not clear it under each
        // other.
        fileParallelism: false,
        testTimeout: 20000,
        hookTimeout: 30000,
    },
});

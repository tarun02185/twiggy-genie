import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Integration suites install and remove city restaurants. Their coordinates
    // contribute to the shared city origin used to freeze checkout estimates.
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
});

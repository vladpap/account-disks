import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit configuration: generates SQL migrations from the Drizzle
 * schema in src/db/schema.ts into the drizzle/ folder. Run with
 * `pnpm db:generate` after changing the schema.
 */
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
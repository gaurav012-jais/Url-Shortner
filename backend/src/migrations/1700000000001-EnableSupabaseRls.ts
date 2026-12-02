import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnableSupabaseRls1700000000001 implements MigrationInterface {
  name = 'EnableSupabaseRls1700000000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Ensure schema additions previously handled in onModuleInit are captured in migrations
    await queryRunner.query(`
      ALTER TABLE "urls" ADD COLUMN IF NOT EXISTS "failed_password_attempts" integer NOT NULL DEFAULT 0;
      ALTER TABLE "urls" ADD COLUMN IF NOT EXISTS "guest_id" character varying(64);
      CREATE INDEX IF NOT EXISTS "idx_urls_guest_id" ON "urls" ("guest_id");
    `);

    await queryRunner.query(`
      ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plan" character varying(50) NOT NULL DEFAULT 'free';
      ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plan_expires_at" TIMESTAMP WITH TIME ZONE;
      ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "profile_picture_url" character varying(500);
    `);

    // 2. Enable Row-Level Security on all public tables (blocks Supabase PostgREST anon/authenticated access)
    const tables = ['users', 'urls', 'clicks', 'refresh_tokens', 'system_settings', 'migrations'];
    for (const table of tables) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = '${table}'
          ) THEN
            EXECUTE 'ALTER TABLE "public"."${table}" ENABLE ROW LEVEL SECURITY';
          END IF;
        END
        $$;
      `);
    }

    // 3. Revoke direct Data API privileges from Supabase anon/authenticated roles (no-op on local Postgres)
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
          REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;
          REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated;
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const tables = ['users', 'urls', 'clicks', 'refresh_tokens', 'system_settings', 'migrations'];
    for (const table of tables) {
      await queryRunner.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = '${table}'
          ) THEN
            EXECUTE 'ALTER TABLE "public"."${table}" DISABLE ROW LEVEL SECURITY';
          END IF;
        END
        $$;
      `);
    }
  }
}

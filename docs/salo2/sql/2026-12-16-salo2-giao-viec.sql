-- Salo2 — Giao việc (khớp prisma/schema.prisma: SaloLink.zaloGlobalId, Salo2Task, Salo2TaskMember, Salo2TaskEvent).
-- Chạy tay trên DB (PostgreSQL) TRƯỚC khi deploy bản backend có module salo2-tasks. Chạy lại an toàn (IF NOT EXISTS).

BEGIN;

ALTER TABLE "salo_links" ADD COLUMN IF NOT EXISTS "zalo_global_id" VARCHAR(64);
CREATE INDEX IF NOT EXISTS "salo_links_zalo_global_id_idx" ON "salo_links"("zalo_global_id");

CREATE TABLE IF NOT EXISTS "salo2_tasks" (
    "id" SERIAL NOT NULL,
    "conversation_key" VARCHAR(160) NOT NULL,
    "conversation_name" VARCHAR(200),
    "is_group" BOOLEAN NOT NULL DEFAULT false,
    "source_msg_id" VARCHAR(40),
    "source_msg_ts" TIMESTAMP(3),
    "title" VARCHAR(300) NOT NULL,
    "content" TEXT,
    "attachments" JSONB,
    "giver_global_id" VARCHAR(64) NOT NULL,
    "giver_name" VARCHAR(200),
    "giver_user_id" INTEGER NOT NULL,
    "deadline" TIMESTAMP(3),
    "done_at" TIMESTAMP(3),
    "done_by_global_id" VARCHAR(64),
    "due_24h_sent_at" TIMESTAMP(3),
    "due_1h_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "salo2_tasks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "salo2_tasks_conversation_key_idx" ON "salo2_tasks"("conversation_key");
CREATE INDEX IF NOT EXISTS "salo2_tasks_giver_global_id_idx" ON "salo2_tasks"("giver_global_id");
CREATE INDEX IF NOT EXISTS "salo2_tasks_deadline_idx" ON "salo2_tasks"("deadline");

CREATE TABLE IF NOT EXISTS "salo2_task_members" (
    "id" SERIAL NOT NULL,
    "task_id" INTEGER NOT NULL,
    "global_id" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200),
    "role" VARCHAR(20) NOT NULL,
    CONSTRAINT "salo2_task_members_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "salo2_task_members_task_id_fkey" FOREIGN KEY ("task_id")
        REFERENCES "salo2_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "salo2_task_members_task_id_global_id_key"
    ON "salo2_task_members"("task_id", "global_id");
CREATE INDEX IF NOT EXISTS "salo2_task_members_global_id_idx" ON "salo2_task_members"("global_id");

CREATE TABLE IF NOT EXISTS "salo2_task_events" (
    "id" SERIAL NOT NULL,
    "task_id" INTEGER NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "actor_global_id" VARCHAR(64),
    "actor_name" VARCHAR(200),
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "salo2_task_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "salo2_task_events_task_id_fkey" FOREIGN KEY ("task_id")
        REFERENCES "salo2_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "salo2_task_events_task_id_created_at_idx"
    ON "salo2_task_events"("task_id", "created_at");

COMMIT;

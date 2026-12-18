-- Salo2 — Bộ sticker công ty (khớp prisma/schema.prisma: Salo2StickerPack, Salo2Sticker).
-- Chạy tay trên DB (PostgreSQL) TRƯỚC khi deploy bản backend có module salo2-stickers. Chạy lại an toàn (IF NOT EXISTS).

BEGIN;

CREATE TABLE IF NOT EXISTS "salo2_sticker_packs" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "salo2_sticker_packs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "salo2_sticker_packs_sort_order_idx" ON "salo2_sticker_packs"("sort_order");

CREATE TABLE IF NOT EXISTS "salo2_stickers" (
    "id" SERIAL NOT NULL,
    "pack_id" INTEGER NOT NULL,
    "path" VARCHAR(300) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "size" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "salo2_stickers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "salo2_stickers_pack_id_fkey" FOREIGN KEY ("pack_id")
        REFERENCES "salo2_sticker_packs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "salo2_stickers_pack_id_sort_order_idx" ON "salo2_stickers"("pack_id", "sort_order");

COMMIT;

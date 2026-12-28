ALTER TABLE "Post" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "PostRevision" (
    "postId" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" INTEGER,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "PostRevision_pkey" PRIMARY KEY ("postId", "revision")
);

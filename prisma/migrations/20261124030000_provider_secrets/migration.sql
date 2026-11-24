-- Migration: 20261124030000_provider_secrets.sql
-- Description: Add ProviderSecret model for encrypted AI API keys
-- Reversible: YES

-- UP
CREATE TABLE IF NOT EXISTS "ProviderSecret" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "lastFour" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSecret_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_provider_key" ON "ProviderSecret"("provider");
CREATE INDEX IF NOT EXISTS "ProviderSecret_provider_idx" ON "ProviderSecret"("provider");

-- DOWN
-- DROP TABLE IF EXISTS "ProviderSecret";

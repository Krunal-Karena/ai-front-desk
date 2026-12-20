-- Enable pgvector: adds the `vector` column type and distance operators (<=> cosine, <-> L2).
-- Runs in every environment (local Docker and Neon), so it lives in a migration, not a Docker init script.
CREATE EXTENSION IF NOT EXISTS vector;

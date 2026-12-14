-- Detached registry admission: Mainnet requires a durable review receipt.
BEGIN;
ALTER TABLE sigil_cloud.delegate_threat_revisions ADD COLUMN review jsonb;
ALTER TABLE sigil_cloud.delegate_threat_revisions ADD CONSTRAINT delegate_revision_review_required CHECK (
  CASE WHEN cluster='mainnet-beta' THEN coalesce(jsonb_typeof(review)='object' AND octet_length(review::text)<=4096
    AND review->>'keyId' ~ '^[a-z0-9][a-z0-9_-]{0,63}$' AND review->>'digest' ~ '^[0-9a-f]{64}$'
    AND review->>'primarySource' LIKE 'https://%' AND jsonb_typeof(review->'transactions')='array'
    AND review->>'reviewedAt' IS NOT NULL,false) ELSE review IS NULL END
);
COMMIT;

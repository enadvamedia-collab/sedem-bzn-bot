-- Čas samodejne objave. Velja le za potrjeno objavo; po poskusu ostane kot podatek.
ALTER TABLE posts ADD COLUMN publish_at timestamptz;
CREATE INDEX posts_due ON posts (publish_at) WHERE publish_at IS NOT NULL AND status = 'approved';

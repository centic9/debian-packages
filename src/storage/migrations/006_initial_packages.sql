-- Initial package catalog selected from the legacy TriggerBuilds.java rules:
-- centic9 repositories ending in -ppa use their latest ppa/* branch, except
-- the explicit blacklist and the ignored centic9/laminar-ppa branch.
INSERT INTO packages (name, provider, repository, ref, enabled, created_at, updated_at)
VALUES
  ('centic9/firehol-ppa', 'github', 'centic9/firehol-ppa', 'ppa/3.1.8+ds-1', 1, datetime('now'), datetime('now')),
  ('centic9/glabels-ppa', 'github', 'centic9/glabels-ppa', 'ppa/3.4.1-5', 1, datetime('now'), datetime('now')),
  ('centic9/kphotoalbum-ppa', 'github', 'centic9/kphotoalbum-ppa', 'ppa/6.1.0-1', 1, datetime('now'), datetime('now')),
  ('centic9/laminar-ppa', 'github', 'centic9/laminar-ppa', 'ppa/1.1-1.1', 1, datetime('now'), datetime('now')),
  ('centic9/mtools-ppa', 'github', 'centic9/mtools-ppa', 'ppa/4.0.48-1', 1, datetime('now'), datetime('now')),
  ('centic9/pacpl-ppa', 'github', 'centic9/pacpl-ppa', 'ppa/6.1.3-1', 1, datetime('now'), datetime('now')),
  ('centic9/pipewire-ppa', 'github', 'centic9/pipewire-ppa', 'ppa/1.0.5-1ubuntu3', 1, datetime('now'), datetime('now')),
  ('centic9/qrencode-ppa', 'github', 'centic9/qrencode-ppa', 'ppa/4.1.1-2', 1, datetime('now'), datetime('now')),
  ('centic9/simple-scan-ppa', 'github', 'centic9/simple-scan-ppa', 'ppa/48.1-0ubuntu2', 1, datetime('now'), datetime('now')),
  ('centic9/tlpui-ppa', 'github', 'centic9/tlpui-ppa', 'ppa/1.8.0', 1, datetime('now'), datetime('now')),
  ('centic9/tob-ppa', 'github', 'centic9/tob-ppa', 'ppa/0.26.cvs.20040226-7', 1, datetime('now'), datetime('now')),
  ('centic9/touchpad-indicator-ppa', 'github', 'centic9/touchpad-indicator-ppa', 'ppa/2.2.3', 1, datetime('now'), datetime('now')),
  ('centic9/unoconv-ppa', 'github', 'centic9/unoconv-ppa', 'ppa/0.9.0', 1, datetime('now'), datetime('now')),
  ('debian/debcraft', 'salsa', 'debian/debcraft', 'debian/0.9.5', 1, datetime('now'), datetime('now')),
  ('live-team/live-build', 'salsa', 'live-team/live-build', 'master', 1, datetime('now'), datetime('now')),
  ('libreoffice-team/libs/lightproof', 'salsa', 'libreoffice-team/libs/lightproof', 'debian/1.6-5', 1, datetime('now'), datetime('now')),
  ('georgesk/partclone', 'salsa', 'georgesk/partclone', 'debian/0.3.49-1', 1, datetime('now'), datetime('now')),
  ('georgesk/clonezilla', 'salsa', 'georgesk/clonezilla', 'debian/5.19.17-1', 1, datetime('now'), datetime('now')),
  ('python-team/packages/python-pysnmp4', 'salsa', 'python-team/packages/python-pysnmp4', 'debian/trixie-backports', 1, datetime('now'), datetime('now')),
  ('centic/borgbackup', 'salsa', 'centic/borgbackup', 'noble_backport', 1, datetime('now'), datetime('now')),
  ('centic/debian-installer-launcher', 'salsa', 'centic/debian-installer-launcher', 'master', 1, datetime('now'), datetime('now')),
  ('go-team/packages/golang-github-anacrolix-dms', 'salsa', 'go-team/packages/golang-github-anacrolix-dms', 'master', 1, datetime('now'), datetime('now')),
  ('go-team/packages/rclone', 'salsa', 'go-team/packages/rclone', 'debian/sid', 1, datetime('now'), datetime('now')),
  ('webext-team/browserpass', 'salsa', 'webext-team/browserpass', 'debian/3.7.2-1', 1, datetime('now'), datetime('now'))
ON CONFLICT(name) DO UPDATE SET
  provider = excluded.provider,
  repository = excluded.repository,
  ref = excluded.ref,
  enabled = excluded.enabled,
  updated_at = excluded.updated_at;

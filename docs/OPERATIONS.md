# Operations

How to keep a CreateNova install safe: backups, restores, and what to check when you run it for
other people.

## Backups

Everything CreateNova knows lives in `DATA_DIR` (default `data/`):

| Path | What |
| --- | --- |
| `createnova.db` (+ `-wal`, `-shm`) | SQLite: accounts, projects, every saved version, tests, lessons |
| `assets/` | Uploaded and generated images |
| `exports/<project>/<export>/` | Exported packages, byte-for-byte what was downloaded |

```bash
npm run backup                          # -> backups/createnova-<UTC time>/
npm run backup -- --out /mnt/bk --keep 14
npm run backup -- --verify backups/createnova-20270101-030000Z
```

You can run it while the server is up. It works in four steps:

1. **The database first.** `VACUUM INTO` writes a compact copy of the database as it stood at a
   single moment, without stopping writers for longer than one read takes. Copying
   `createnova.db` directly would be unsafe: in WAL mode the newest writes may still be in
   `-wal`.
2. **Then the files.** Each image or export file is written before the database row that points
   at it. So by the time the files are copied, every file the snapshot refers to already exists.
   Files created after the snapshot come along as harmless extras.
3. **A manifest and a check.** `manifest.json` records the schema version, row counts, the
   database's SHA-256, and every file with its size. Before the backup counts, it is reopened
   read-only and must pass `PRAGMA integrity_check`, match the checksum and counts, and have every
   listed file present at its full size.
4. **Only then the final name.** Until the check passes, the backup sits in `….partial`. A
   crash mid-backup never leaves something that looks complete.

`--keep N` removes all but the newest N backups after a successful one. Schedule it with cron or
Task Scheduler, and keep at least one copy on another disk or machine.

### Restore

1. Stop the server.
2. Move the current `DATA_DIR` aside. Don't delete it until the restore works.
3. Check the backup: `npm run backup -- --verify <backup dir>`.
4. Copy the backup's `createnova.db`, `assets/` and `exports/` into an empty `DATA_DIR`. The
   `manifest.json` file is harmless if it comes along.
5. Start the server. If the backup came from an older version, its migrations run on start, the
   same as for an upgrade.

`test/backup.test.js` does exactly this. It backs up a running server, restores into a fresh
directory, starts a server on it, and checks that the projects, versions, exports and files
match.

import {archiveDaily} from './archive.mjs';
export async function backup(sql) {
  await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(22348901)`,
    sql`CREATE TEMP TABLE daily_accounts ON COMMIT DROP AS
      SELECT DISTINCT owner FROM yz_clip WHERE NOT deleted
      EXCEPT SELECT owner FROM yz_backup_day WHERE day=current_date`,
    sql`INSERT INTO yz_backup(owner,id,body,first_day,last_day)
      SELECT c.owner,c.id,c.body,current_date,current_date FROM yz_clip c
      JOIN daily_accounts a ON a.owner=c.owner WHERE NOT c.deleted
      ON CONFLICT(owner,id) DO UPDATE SET last_day=current_date`,
    sql`INSERT INTO yz_backup_day(owner,day,total,prefs)
      SELECT b.owner,current_date,count(*),cfg.prefs FROM yz_backup b
      JOIN daily_accounts a ON a.owner=b.owner LEFT JOIN yz_config cfg ON cfg.owner=b.owner
      WHERE b.last_day=current_date GROUP BY b.owner,cfg.prefs`,
    ...archiveDaily(sql),
    sql`DELETE FROM yz_backup_day WHERE day<current_date-29`,
    sql`DELETE FROM yz_backup WHERE last_day<current_date-29`,
    sql`UPDATE yz_clip SET body=NULL WHERE deleted AND body IS NOT NULL AND changed_at<=now()-interval '30 days'`,
    sql`DELETE FROM yz_usage WHERE day<current_date-93`,
    sql`DELETE FROM yz_invite WHERE revoked OR used>=max_uses OR expires_at<=now()`,
    sql`DELETE FROM yz_device WHERE expires_at<=now()`
  ],{isolationLevel:'RepeatableRead'});
}

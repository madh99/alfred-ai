import { describe, it, expect } from 'vitest';
import { breitesFenster, uhrzeitVergleich } from './uhrzeit-pruefung.js';

describe('v2054 Startfenster per Uhrzeit', () => {
  it('Realfall a248eb51 und alle Schreibformen', () => {
    for (const b of [
      `set -eu; t=$(TZ=Europe/Vienna date +%Y-%m-%dT%H:%M); printf '%s\\n' "$t" | grep -E '^2026-12-28T00:3[5-9]$'; echo OK`,
      `TZ=Europe/Vienna date +%H:%M | grep -qE '^00:3[5-9]$' && echo OK`,
      `date '+%F %T' | awk '$2 < "00:40:00"{print "OK"}'`,
      `[ "$(date +%H%M)" -le 0039 ] && echo OK`,
      `[[ $(date +%R) =~ ^00:3 ]] && echo OK`,
      `test $(date +%H) -lt 5 && echo OK`,
      `h=$(date +%H); m=$h; if [ "$m" -ge 4 ]; then exit 1; fi; echo OK`,
      `case $(date +%H) in 00|01) echo OK;; *) exit 1;; esac`,
      `t=\`date +%H%M\`; (( 10#$t < 40 )) && echo OK`,
      `grep -E '^00:3' <<<"$(date +%H:%M)"`,
      `printf -v t '%(%H%M)T' -1; [ "$t" -lt 0040 ] && echo OK`,
      `[ $(date +%s) -lt 1798414740 ] && echo OK`,
      `[ $(date +%s) -lt $(date -d '2026-12-28 00:40' +%s) ] && echo OK`,
      `date -Iminutes | grep '^2026-12-28T00:3'`,
      `python3 -c "import datetime; n=datetime.datetime.now(); assert n.hour==0 and n.minute<40; print('OK')"`,
      `python3 -c "import time; print('OK' if time.strftime('%H%M')<'0040' else 'ZU SPAET')"`,
      `if ((Get-Date).Hour -lt 5) { 'OK' }`,
      `if ((Get-Date -Format 'HHmm') -le '0039') { 'OK' }`,
    ]) expect(uhrzeitVergleich(b), b).toBeDefined();
  });
  it('breites Fenster der Update-Vorlage zulässig, enges oder verfehltes nicht', () => {
    const b = (von: string, bis: string) => `python3 -c "import datetime;from zoneinfo import ZoneInfo;n=datetime.datetime.now(ZoneInfo('Europe/Vienna')).strftime('%H:%M');assert '${von}'<=n<'${bis}','ausserhalb: '+n;print('OK',n)"`;
    expect(breitesFenster(b('00:30', '02:15'), '2026-12-28T23:30:00Z')).toBe(true);
    expect(breitesFenster(b('00:30', '02:15'))).toBe(true);
    expect(breitesFenster(b('00:35', '00:40'), '2026-12-28T23:35:00Z')).toBe(false);
    expect(breitesFenster(b('00:30', '02:15'), '2026-12-29T01:00:00Z')).toBe(false); // nur 15 min Rest
    expect(breitesFenster(b('00:30', '02:15'), '2026-12-28T22:00:00Z')).toBe(false); // vor dem Fenster
    expect(breitesFenster(b('00:30', '02:15') + "; [ $(date +%H%M) -lt 0040 ]")).toBe(false);
  });
  it('kein Fehlalarm: Ausgabe, Dateinamen, Altersprüfung, Datum', () => {
    for (const b of [
      `date '+%F %T'; docker ps | grep -c healthy`,
      `echo "Start $(date +%H:%M)"; systemctl is-active docker | grep active`,
      `f=/srv/dump-$(date +%Y%m%d-%H%M).sql; echo "$f"`,
      `[ $(( $(date +%s) - $(stat -c %Y /srv/x.dump) )) -lt 86400 ] && echo FRISCH`,
      `date +%F | grep 2026-12-28`,
      `grep 'update' /var/log/dpkg.log | tail -1`,
      `python3 -c "import time,os; print(time.time()-os.path.getmtime('/srv/x') < 86400)"`,
      `(Get-Date) - (Get-Item C:/x).LastWriteTime | Where-Object { $_.TotalHours -lt 24 }`,
      `awk '$1 ~ /:(vzdump|replicate):/ && NF<4{bad=1} END{exit bad}' /var/log/pve/tasks/active`,
    ]) expect(uhrzeitVergleich(b), b).toBeUndefined();
  });
});

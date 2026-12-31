import { describe, it, expect } from 'vitest';
import { breitesFenster, festesDatumVergleich, uhrzeitVergleich } from './uhrzeit-pruefung.js';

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

describe('v2066 festes Datum', () => {
  it('Realfall 34783317 und alle Schreibformen', () => {
    for (const b of [
      `x=1; case $(TZ=Europe/Vienna date +%FT%H:%M) in 2026-12-30T22:[012][0-9]) ;; *) echo ZEITFENSTER_GESCHLOSSEN; exit 1;; esac; apt-get -y install x`,
      `now=$(TZ=Europe/Vienna date +%Y%m%d%H%M); test "$now" -ge 202612300805; test "$now" -lt 202612300900; pvesm status`,
      `t=$(TZ=Europe/Vienna date +%Y-%m-%dT%H:%M); printf '%s\n' "$t" | grep -E '^2026-12-29T00:(3[5-9]|4[0-9])$'`,
      `[[ $(date +%F) == 2026-12-29 ]] || exit 1`,
      `[ "$(date +%F)" = "2026-12-29" ] && echo OK`,
      `date +%F | grep 2026-12-28`,
      `[ $(date +%s) -lt 1798414740 ] && echo OK`,
      `end=$(date -d '2026-12-28 00:40' +%s); [ $(date +%s) -lt $end ]`,
      `TZ=Europe/Vienna date +%Y%m%d%H%M | grep -Ex '20261122(22(3[5-9]|[45][0-9]))'`,
      `python3 -c "from datetime import datetime as D; assert D.fromisoformat('2026-11-23T00:00:00+01:00')<=D.now().astimezone()<D.fromisoformat('2026-11-24T00:00:00+01:00')"`,
      `python3 -c 'from datetime import datetime as D; assert D.now().astimezone()<D.fromisoformat(\"2026-11-24T03:15:00+01:00\")'`,
      `def gate():\n now=D.now(z); assert D(2026,12,31,0,35,tzinfo=z)<=now<D(2026,12,31,1,30,tzinfo=z)`,
      `n=datetime.datetime.now(ZoneInfo('Europe/Vienna')); assert n.date().isoformat()=='2026-11-06' and n.hour<11`,
      `if ((Get-Date) -gt [datetime]'2026-12-30') { exit 1 }`,
      `$ende = [datetime]'2026-12-30'; if ((Get-Date) -gt $ende) { exit 1 }`,
    ]) expect(festesDatumVergleich(b), b).toBeDefined();
  });
  it('Datum als Datenwert, Dateiname, Altersprüfung und relative Frist bleiben erlaubt', () => {
    for (const b of [
      `date +%s > /run/alfred-authproxy-r2-20261224/start`,
      `cd /srv/pg-b-20261101; echo "Start $(date +%H:%M)" >> lauf.log; test -f ok.json`,
      `end=$(($(date +%s)+120)); while test "$(date +%s)" -lt "$end"; do sleep 1; done; ls /srv/x-20261229`,
      `pvesm list pbs-pve2 | grep 'pbs-pve2:backup/vm/122/2026-12-23T03:09:14Z'; date +%F`,
      `p=/srv/dump-$(date +%Y%m%d).sql; test -s "$p"; grep -F 'version 2026-12-01' /etc/app.conf`,
      `t=q["last_sync"]; assert t>=1798003800 and q["last_try"]==t and 0<=time.time()-t<=3600`,
      `cutoff=D(2026,12,31,0,35).timestamp(); now=time.time(); fresh=[u for u in rows if cutoff<=int(u,16)<=now]`,
      `a=[x for x in p.iterdir() if x.name >= "2026-12-30T08:00:00Z"]; end=time.monotonic()+900`,
      `apt-cache policy x | grep 1.26.3-0+deb13u1`,
    ]) expect(festesDatumVergleich(b), b).toBeUndefined();
  });
});

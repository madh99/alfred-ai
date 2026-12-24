import { describe, it, expect } from 'vitest';
import { BEFEHL_MAX_ZEICHEN, skriptFallen, befehlNurLesend, ownerFristS, sshSchlucktSkript, startAusRun } from './change-schritte.js';

// v2029 — Realfall 24.12. (09d0d993, erster Lauf)
describe('v2029 ssh liest das Skript von der Standardeingabe mit', () => {
  const j = (...z: string[]) => z.join('\n');
  it('beanstandet alle Schreibformen', () => {
    for (const b of [
      j("bash -s <<'EOF'", 'ssh root@10.0.0.5 systemctl is-active docker', 'echo weiter', 'EOF'),
      j('sudo bash <<EOF', 'timeout 10 ssh -o BatchMode=yes h true', 'EOF'),
      j("ssh root@pve3 'bash -s' <<'EOF'", 'x=$(ssh h cat /etc/hostname)', 'EOF'),
      j("ssh -o BatchMode=yes root@pve3 <<'EOF'", '/usr/bin/ssh h uptime', 'EOF'),
      j('cat <<EOF | sudo bash -s', 'ssh h uptime && echo ok', 'EOF'),
      j("sh -eu <<'EOF'", 'SSH="ssh -o BatchMode=yes"', '$SSH h uptime', 'EOF'),
      j("bash -s -- a b <<'EOF'", 'if ! ssh h "a; b"; then exit 1; fi', 'EOF'),
      j("bash <<'EOF'", `python3 -c "import subprocess; subprocess.run(['ssh','h','uptime'])"`, 'EOF'),
      j("bash <<'EOF'", 'v="$(ssh h uptime)"', 'EOF'),
      'while read -r h; do ssh "$h" uptime; done < /srv/hosts',
      j('cat /srv/hosts | while IFS= read -r h', 'do', '  ssh root@$h uptime', 'done'),
      j("cat > /srv/x.sh <<'SKRIPT'", "bash -s <<'IN'", 'ssh h uptime', 'IN', 'SKRIPT', 'bash /srv/x.sh'),
    ]) expect(sshSchlucktSkript(b), b).toContain('ssh -n');
  });
  it('kein Fehlalarm', () => {
    for (const b of [
      'ssh h uptime; echo ok',
      j("bash -s <<'EOF'", 'ssh -n h uptime', 'ssh -nT -o BatchMode=yes h uptime', 'ssh -o StdinNull=yes h uptime', "ssh h 'a; b' </dev/null", 'EOF'),
      j("bash <<'EOF'", 'echo x | ssh h cat', "ssh h bash -s <<'IN'", 'uptime', 'IN', 'EOF'),
      j("cat > /srv/x.sh <<'SKRIPT'", 'ssh h uptime', 'SKRIPT', 'bash /srv/x.sh'),
      j("python3 - <<'PY'", "subprocess.run(['ssh','h','uptime'])", 'PY'),
      j("bash <<'EOF'", 'SSH="ssh -n -o BatchMode=yes"', '$SSH h uptime', '# ssh h uptime', 'systemctl restart ssh', 'cat /etc/ssh/sshd_config', 'EOF'),
      'while read -r -u 3 h; do ssh "$h" uptime; done 3< /srv/hosts',
      'while read -r h; do ssh -n "$h" uptime; done < /srv/hosts',
      j("psql -f - <<'SQL'", 'select 1;', 'SQL'),
    ]) expect(sshSchlucktSkript(b), b).toBeUndefined();
  });
});

describe('v2029 Direktstart aus /run (noexec)', () => {
  it('beanstandet alle Schreibformen', () => {
    for (const b of [
      '/run/alfred/routine.sh', 'chmod 700 /run/a.sh && /run/a.sh --los', 'sudo timeout 30 /var/run/x/a.sh', 'if /run/a.sh; then echo ok; fi',
      'D=/run/alfred-x; "$D/a.sh" start', 'systemd-run --unit=u --collect -p Type=exec /run/a.sh', 'ExecStart=/run/a.sh', 'ForceCommand /run/guard.sh',
      'command="/run/guard.sh",no-pty ssh-ed25519 AAAA', "subprocess.run(['/run/a.sh','x'], check=True)", "P = '/run/a.sh'\nsubprocess.run([P, 'x'])", 'x=$(/run/a.sh)', '(/run/a.sh)', "sh -c '/run/a.sh los'", 'D=/run/x; "$D"/a.sh',
    ]) expect(startAusRun(b), b).toContain('noexec');
  });
  it('kein Fehlalarm', () => {
    for (const b of [
      'bash /run/a.sh', 'python3 /run/x/routine.py', 'systemd-run --unit=u /bin/bash /run/a.sh', 'cat /run/a.pid', 'test -S /run/docker.sock && echo da', 'rm -f -- /run/a.sh',
      'ExecStart=/usr/bin/python3 /run/a.py', "for p in ['/run/a','/run/b']: print(p)", 'D=/run/alfred-x; mkdir -p "$D"; bash "$D/a.sh"', 'curl --unix-socket /run/docker.sock http://x', 'docker run -v /run/docker.sock:/run/docker.sock x', '# /run/a.sh',
      // echte Pläne, an denen die erste Fassung falsch anschlug (a248eb51, 42bb0687, a4c1b1e8, e87d1e8d, 120684ae, fa1a92bb)
      'f=$(mktemp /run/x.XXXXXXXX)\ntrap \'rm -f -- "$f"\' EXIT\nbash "$f"', "self.sock.connect('/var/run/docker.sock')", "lock=open('/run/lock/x.lock','w')", "if p.Path('/var/run/reboot-required').exists(): pass",
      'w=/run/x\ninstall -d -m 700 "$w"\ncmp "$w/a" "$w/b"', 'files=(/run/x/*.deb); echo', 'w=/run/x\n[[ -d /srv && ! -L $w && -f $w/a ]]', 'p=/run/x-upid\ntest ! -e "$p"',
    ]) expect(startAusRun(b), b).toBeUndefined();
  });
});

describe('v2029 Scheinrückwege und Owner-Frist', () => {
  it('Befehle ohne Wirkung zählen als nur lesend', () => {
    for (const b of ['echo erledigt', ':', 'true', 'exit 0', 'sleep 5; echo ok', 'echo ok >/dev/null 2>&1', "sh -c 'echo ok'", 'set -eu\necho "nichts zu tun"', '# nichts\ntrue', 'logger zurueck'])
      expect(befehlNurLesend(b), b).toBe(true);
    for (const b of ["sh -c 'rm -f /srv/x'", 'echo ok >/dev/null; rm -f /srv/x', 'echo 1 > /proc/sys/vm/x', 'sleep 5 && systemctl start x']) expect(befehlNurLesend(b), b).toBe(false);
  });
  it('Standard-Zeitlimit heißt keine Frist', () => {
    expect(ownerFristS({ art: 'owner', zeitlimitS: 600 })).toBeUndefined();
    expect(ownerFristS({ art: 'owner', zeitlimitS: 300 })).toBe(300);
    expect(ownerFristS({ art: 'aktion', zeitlimitS: 300 })).toBeUndefined();
  });
});

describe('v2030 Laufzeit der Prüfung bleibt begrenzt', () => {
  it('ungünstige Eingaben: kein exponentielles Zurückgehen, Überlänge wird beanstandet', () => {
    const start = Date.now();
    for (const b of ['systemd-run ' + '--a="x" '.repeat(5000) + '!', 'systemd-run ' + '-t -t '.repeat(5000) + '!', "ssh " + '-p -p '.repeat(5000) + "<<'E'\nx\nE", "sh " + '-e '.repeat(5000) + "x <<'E'\nssh h\nE", 'sudo '.repeat(5000) + 'x']) { skriptFallen(b); befehlNurLesend(b); }
    expect(Date.now() - start).toBeLessThan(5000);
    expect(skriptFallen('a'.repeat(BEFEHL_MAX_ZEICHEN + 1))[0]).toContain('zu lang');
  });
});

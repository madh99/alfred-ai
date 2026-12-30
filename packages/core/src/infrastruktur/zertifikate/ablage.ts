/**
 * v2059 — Zertifikat am Linux-Ziel ablegen: neues Paar in einen eigenen Unterordner, Hash nachlesen, dann den Verweis „current“ in einem
 * Zug umstellen. So sieht ein Dienst nie Kette und Schlüssel aus verschiedenen Zertifikaten. Verwaltet wird nur, was die Marke trägt.
 */
import { createHash } from 'node:crypto';
import { ZIEL_ORDNER, type ZertDeps, type ZertZiel } from './dienst.js';

export type RootLauf = (zugang: string, skript: string, eingabe?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const MARKE = '.alfred-zertifikat';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');

/** Alle Skripte laufen in sh -c '…' — sie dürfen keine einfachen Anführungszeichen enthalten */
export const ABLAGE_SKRIPTE = {
  vorbereiten: (o: string, v: string) => [
    'set -eu; umask 077',
    `if test -L ${o}; then echo "Zielordner ist ein Verweis" >&2; exit 3; fi`,
    `if test -d ${o} && test ! -f ${o}/${MARKE} && test -n "$(ls -A ${o})"; then echo "Zielordner ist nicht leer und nicht von Alfred angelegt" >&2; exit 3; fi`,
    `(umask 022; mkdir -p ${o}); test "$(realpath ${o})" = ${o}; touch ${o}/${MARKE}; chmod 0755 ${o}`,
    `rm -rf -- ${o}/${v}.neu; mkdir ${o}/${v}.neu`,
  ].join('; '),
  schreiben: (o: string, v: string, datei: string) => `set -eu; umask 077; cat > ${o}/${v}.neu/${datei}`,
  umschalten: (o: string, v: string, uid: number, hashKette: string, hashSchluessel: string) => [
    `set -eu; cd ${o}`,
    `test "$(sha256sum ${v}.neu/fullchain.pem | cut -c1-64)" = ${hashKette}; test "$(sha256sum ${v}.neu/privkey.pem | cut -c1-64)" = ${hashSchluessel}`,
    `chmod 0444 ${v}.neu/fullchain.pem; chmod 0400 ${v}.neu/privkey.pem; chmod 0500 ${v}.neu; chown -R ${uid}:${uid} ${v}.neu`,
    `rm -rf -- ${v}.alt; if test -d ${v}; then mv -T ${v} ${v}.alt; fi; mv -T ${v}.neu ${v}`,
    `rm -f -- current.neu; ln -s ${v} current.neu; mv -T current.neu current; test "$(readlink current)" = ${v}`,
    `for x in z-*; do if test "$x" != ${v}; then rm -rf -- "$x"; fi; done; echo ABGELEGT`,
  ].join('; '),
  neuLaden: (c: string) => `if test "$(docker inspect -f "{{.State.Running}}" ${c} 2>/dev/null)" = true; then docker kill --signal HUP ${c} >/dev/null && echo NEU_GELADEN; else echo NICHT_GESTARTET; fi`,
  lesen: (o: string, domain: string, adresse?: string) => [
    `if test -f ${o}/current/fullchain.pem; then echo "ABGELEGT $(openssl x509 -in ${o}/current/fullchain.pem -noout -fingerprint -sha256 | cut -d= -f2)"; fi`,
    ...(adresse ? [`echo "AUSGELIEFERT $(timeout 10 openssl s_client -connect ${adresse} -servername ${domain} </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2)"`] : []),
  ].join('; '),
  entfernen: (o: string) => [
    `set -eu; if test ! -e ${o}; then echo ENTFERNT; exit 0; fi`,
    `if test -L ${o} || test ! -f ${o}/${MARKE}; then echo "Zielordner ist nicht von Alfred angelegt" >&2; exit 3; fi`,
    `cd ${o}; rm -rf -- current current.neu z-* ${MARKE}; cd /; rmdir ${o} 2>/dev/null || true; echo ENTFERNT`,
  ].join('; '),
};

export function zielAblage(lauf: RootLauf, schlafe: (ms: number) => Promise<void>): Pick<ZertDeps, 'ablegen' | 'gelesen' | 'entfernen'> {
  const ordner = (z: ZertZiel) => { if (!ZIEL_ORDNER.test(z.ordner)) throw new Error('ungültiger Zielordner'); return z.ordner; };
  const root = async (z: ZertZiel, was: string, skript: string, eingabe?: string) => {
    const r = await lauf(z.zugang, skript, eingabe);
    if (r.code !== 0) throw new Error(`${z.zugang}: ${was} gescheitert (Exit ${r.code}: ${r.stderr.trim().split('\n').slice(-2).join(' ').slice(-240)})`);
    return r.stdout;
  };
  return {
    ablegen: async (z, kette, schluessel, fingerabdruck) => {
      const o = ordner(z); const v = `z-${fingerabdruck.slice(0, 16)}`;
      await root(z, 'Zielordner vorbereiten', ABLAGE_SKRIPTE.vorbereiten(o, v));
      await root(z, 'Kette ablegen', ABLAGE_SKRIPTE.schreiben(o, v, 'fullchain.pem'), kette);
      await root(z, 'Schlüssel ablegen', ABLAGE_SKRIPTE.schreiben(o, v, 'privkey.pem'), schluessel);
      await root(z, 'Umschalten', ABLAGE_SKRIPTE.umschalten(o, v, z.uid, sha256(kette), sha256(schluessel)));
      if (!z.container) return { neuGeladen: false };
      const neuGeladen = /NEU_GELADEN/.test(await root(z, `Container ${z.container} neu laden`, ABLAGE_SKRIPTE.neuLaden(z.container)));
      if (neuGeladen) await schlafe(3_000); // bis neue Verbindungen das neue Zertifikat bekommen
      return { neuGeladen };
    },
    gelesen: async (z, domain) => {
      const t = await root(z, 'Stand lesen', ABLAGE_SKRIPTE.lesen(ordner(z), domain, z.adresse));
      const f = (was: string) => new RegExp(`^${was} ([0-9A-F:]{95})$`, 'm').exec(t)?.[1]?.replace(/:/g, '').toLowerCase();
      const abgelegt = f('ABGELEGT'), ausgeliefert = f('AUSGELIEFERT');
      return { ...(abgelegt ? { abgelegt } : {}), ...(ausgeliefert ? { ausgeliefert } : {}) };
    },
    entfernen: async (z) => { await root(z, 'Entfernen', ABLAGE_SKRIPTE.entfernen(ordner(z))); },
  };
}

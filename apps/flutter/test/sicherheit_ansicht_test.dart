import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:alfred_app/sicherheit_ansicht.dart';

void main() {
  test('1.91.0: EPSS mit Perzentil, ohne Perzentil wie bisher', () {
    expect(epssText(0.42, 0.97), 'EPSS 42 % · Perzentil 97');
    expect(epssText(0.012, null), 'EPSS 1.2 %');
    expect(epssText(null, null), 'EPSS —');
  });

  test('1.92.0: Stand der automatischen Planung', () {
    expect(planungText({'art': 'ohne_wirkung', 'text': 'Auch emby:latest behebt nichts'}), 'Automatische Planung: kein Fix beim Hersteller — Auch emby:latest behebt nichts');
    expect(planungText({'art': 'nur_auf_anforderung', 'text': 'kein Snapshot-Rückweg'}), startsWith('Automatische Planung: nur auf Anforderung'));
    expect(planungText(null), '');
    expect(planungText({'art': 'nur_hauptversion', 'text': 'x'}), startsWith('Automatische Planung: Fix nur mit neuer Hauptversion'));
    expect(planungText({'art': 'ohne_change', 'text': 'Hauptversion', 'geprueft': 'mongod --version'}), endsWith('\nGeprüft: mongod --version'));
    expect(planungWege({'wege': ['a', 'b', 'c', 'd', 3]}), ['a', 'b', 'c']);
    expect(planungWege(null), isEmpty);
    expect(migrationMoeglich({'art': 'container'}, {'art': 'ohne_change'}), isTrue);
    expect(migrationMoeglich({'art': 'host'}, {'art': 'ohne_change'}), isFalse);
    expect(migrationMoeglich({'art': 'container'}, {'art': 'geplant'}), isFalse);
  });

  testWidgets('1.89.0: Sicherheit zeigt Lage, filtert nach Handlungsbedarf, öffnet das Detail', (t) async {
    final abrufe = <String>[];
    final u = {
      'stand': '2026-11-29T05:00:00Z', 'komponenten': 2, 'ohneZuordnung': 0, 'nichtGeprueft': 0, 'ueberfaellig': 1, 'ampel': 'rot',
      'offen': {'kritisch': 1, 'hoch': 0, 'mittel': 3, 'niedrig': 0}, 'handlungsbedarf': {'kritisch': 1, 'hoch': 0},
      'zeilen': [
        {'id': 'k1', 'schluessel': 'h1/vault', 'host': 'h1', 'name': 'vault', 'art': 'container', 'anwendung': 'vaultwarden', 'version': '1.30.5', 'ziel': '1.37.5', 'erreichbar': true,
          'zaehler': {'kritisch': 1, 'hoch': 0, 'mittel': 0, 'niedrig': 0}, 'hoechste': 'kritisch', 'cvss': 9.8, 'kev': false, 'handlungsbedarf': true, 'frist': '2026-11-28T00:00:00Z',
          'ueberfaellig': true, 'status': 'Change geplant', 'change': {'id': 'c1234567-x', 'titel': 'A2', 'status': 'submitted'}, 'nichtGeprueft': [], 'zuletzt': '2026-11-29T05:00:00Z'},
        {'id': 'k2', 'schluessel': 'h2/nginx', 'host': 'h2', 'name': 'nginx', 'art': 'container', 'erreichbar': false,
          'zaehler': {'kritisch': 0, 'hoch': 0, 'mittel': 3, 'niedrig': 0}, 'hoechste': 'mittel', 'kev': false, 'handlungsbedarf': false, 'ueberfaellig': false, 'status': 'kein Handlungsbedarf', 'nichtGeprueft': [], 'zuletzt': '2026-11-29T05:00:00Z'},
      ],
    };
    final d = {'komponente': {'id': 'k1', 'host': 'h1', 'name': 'vault', 'art': 'container', 'erreichbar': true, 'nichtGeprueft': [], 'zuletzt': '2026-11-29T05:00:00Z'},
      'treffer': [{'id': 'CVE-2024-1', 'paket': 'vaultwarden', 'installiert': '1.30.5', 'behoben': '1.32.0', 'cvss': 9.8, 'schwere': 'kritisch', 'stufe': 'kritisch', 'titel': 'Lücke', 'link': '', 'quellen': ['github'], 'aliase': [], 'erkannt': '2026-11-26T00:00:00Z', 'basis': false, 'handlungsbedarf': true}],
      'gesamt': 1, 'gekuerzt': false};
    int? anzahl;
    await t.pumpWidget(MaterialApp(home: Scaffold(body: SicherheitAnsicht(
      json: (p, {methode = 'GET', koerper}) async { abrufe.add(p); return p.endsWith('/k1') ? d : u; }, aufAnzahl: (n) => anzahl = n))));
    await t.pumpAndSettle();
    expect(abrufe.first, '/api/geraete/sicherheit');
    expect(anzahl, 1);
    expect(find.text('Kritischer Handlungsbedarf'), findsOneWidget);
    expect(find.byKey(const Key('sicherheit-h1/vault')), findsOneWidget);
    expect(find.byKey(const Key('sicherheit-h2/nginx')), findsNothing);
    await t.tap(find.textContaining('Alle ('));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('sicherheit-h2/nginx')), findsOneWidget);
    await t.tap(find.byKey(const Key('sicherheit-h1/vault')));
    await t.pumpAndSettle();
    expect(abrufe.last, '/api/geraete/sicherheit/k1');
    expect(find.text('CVE-2024-1'), findsOneWidget);
    expect(find.textContaining('1.30.5 → 1.32.0'), findsOneWidget);
  });

  testWidgets('1.89.1: „Jetzt prüfen“ stößt den Lauf per POST an und zeigt die Antwort', (t) async {
    final abrufe = <String>[];
    final u = {'stand': '2026-11-29T05:00:00Z', 'komponenten': 0, 'ohneZuordnung': 0, 'nichtGeprueft': 0, 'ueberfaellig': 0, 'ampel': 'gruen',
      'offen': {'kritisch': 0, 'hoch': 0, 'mittel': 0, 'niedrig': 0}, 'handlungsbedarf': {'kritisch': 0, 'hoch': 0}, 'zeilen': <dynamic>[]};
    await t.pumpWidget(MaterialApp(home: Scaffold(body: SicherheitAnsicht(
      json: (p, {methode = 'GET', koerper}) async { abrufe.add('$methode $p'); return p.endsWith('/pruefen') ? {'gestartet': true, 'text': 'Lauf gestartet'} : u; }))));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('sicherheit-pruefen')));
    await t.pumpAndSettle();
    expect(abrufe.last, 'POST /api/geraete/sicherheit/pruefen');
    expect(find.text('Lauf gestartet'), findsOneWidget);
  });

  testWidgets('1.90.0: Verlauf und Behebungszeit; Status „akzeptiert bis“ in der Liste', (t) async {
    final u = {'stand': '2026-11-29T05:00:00Z', 'komponenten': 1, 'ohneZuordnung': 0, 'nichtGeprueft': 0, 'ueberfaellig': 0, 'ampel': 'gruen',
      'offen': {'kritisch': 1, 'hoch': 0, 'mittel': 0, 'niedrig': 0}, 'handlungsbedarf': {'kritisch': 0, 'hoch': 0},
      'zeilen': [{'id': 'k1', 'schluessel': 'h/a', 'host': 'h', 'name': 'a', 'art': 'container', 'erreichbar': false, 'zaehler': {'kritisch': 1, 'hoch': 0, 'mittel': 0, 'niedrig': 0},
        'hoechste': 'kritisch', 'kev': false, 'handlungsbedarf': false, 'ueberfaellig': false, 'status': 'akzeptiert', 'akzeptiertBis': '2026-12-31T23:59:59.000Z', 'akzeptiertGrund': 'intern', 'nichtGeprueft': [], 'zuletzt': '2026-11-29T05:00:00Z'}],
      'verlauf': {'zeitraumTage': 90, 'tage': [{'datum': '2026-11-28', 'kritisch': 2, 'hoch': 1, 'mittel': 0}, {'datum': '2026-11-29', 'kritisch': 1, 'hoch': 1, 'mittel': 0}],
        'behebung': [{'stufe': 'kritisch', 'anzahl': 3, 'mittelTage': 1.5}, {'stufe': 'hoch', 'anzahl': 0}]}};
    await t.pumpWidget(MaterialApp(home: Scaffold(body: SicherheitAnsicht(json: (p, {methode = 'GET', koerper}) async => u))));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('sicherheit-verlauf')), findsOneWidget);
    expect(find.text('Mittlere Zeit bis behoben (90 Tage): kritisch 1.5 Tage (3) · hoch —'), findsOneWidget);
    await t.tap(find.textContaining('Alle ('));
    await t.pumpAndSettle();
    expect(find.textContaining('akzeptiert bis 31.12.2026'), findsOneWidget);
  });

  testWidgets('1.90.0: Detail — Change vorschlagen und akzeptieren mit Bestätigung, Annahme aufheben', (t) async {
    final posts = <Map<String, dynamic>>[];
    var d = <String, dynamic>{'komponente': {'id': 'k1', 'host': 'h', 'name': 'a', 'art': 'container', 'erreichbar': false, 'nichtGeprueft': [], 'zuletzt': '2026-11-29T05:00:00Z'},
      'treffer': [{'id': 'CVE-1', 'paket': 'p', 'installiert': '1', 'behoben': '2', 'schwere': 'kritisch', 'stufe': 'kritisch', 'titel': '', 'link': '', 'quellen': ['github'], 'aliase': [], 'erkannt': '2026-11-28T00:00:00Z', 'basis': false, 'handlungsbedarf': true}],
      'gesamt': 1, 'gekuerzt': false};
    await t.pumpWidget(MaterialApp(home: SicherheitDetail(id: 'k1', titel: 'h / a', json: (p, {methode = 'GET', koerper}) async {
      if (methode == 'POST') { posts.add(koerper!); if (koerper['aktion'] == 'akzeptieren') { d = {...d, 'treffer': [{...(d['treffer'] as List).first as Map<String, dynamic>, 'handlungsbedarf': false, 'akzeptiertBis': '2999-01-01T23:59:59.000Z'}]}; } return {'ok': true, 'text': 'ok ${koerper['aktion']}'}; }
      return d;
    })));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('sicherheit-vorschlagen')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('vorschlagen-ja')));
    await t.pumpAndSettle();
    expect(posts.last, {'aktion': 'change_vorschlagen'});
    expect(find.text('ok change_vorschlagen'), findsOneWidget);

    await t.tap(find.byKey(const Key('sicherheit-akzeptieren')));
    await t.pumpAndSettle();
    expect(t.widget<FilledButton>(find.byKey(const Key('akzeptieren-ja'))).onPressed, isNull); // ohne Grund nicht möglich
    await t.enterText(find.byKey(const Key('akzeptieren-grund')), 'nur intern');
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('akzeptieren-ja')));
    await t.pumpAndSettle();
    expect(posts.last['aktion'], 'akzeptieren');
    expect(posts.last['grund'], 'nur intern');
    expect(posts.last['bis'], matches(RegExp(r'^\d{4}-\d{2}-\d{2}$')));
    expect(find.byKey(const Key('sicherheit-aufheben')), findsOneWidget);
    await t.tap(find.byKey(const Key('sicherheit-aufheben')));
    await t.pumpAndSettle();
    expect(posts.last, {'aktion': 'aufheben'});
  });
}

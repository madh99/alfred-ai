import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:alfred_app/sicherheit_ansicht.dart';

void main() {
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
}

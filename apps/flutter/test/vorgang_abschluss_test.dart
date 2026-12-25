import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:alfred_app/vorgaenge.dart';

// 1.13.0 — Spec „Entscheiden statt Abhaken" E1: „Was war es?" / „Und künftig?", Alfreds Vorschlag vorausgewählt
void main() {
  test('Vorauswahl: Alfreds Vorschlag erst beim dritten „kein Problem", nie bei Sicherheitsbefunden', () {
    expect(kuenftigVorauswahl(art: 'kein_problem', befund: true, nieStumm: false, keinProblemBisher: 2), 'stumm');
    expect(kuenftigVorauswahl(art: 'kein_problem', befund: true, nieStumm: false, keinProblemBisher: 1), 'wie_heute');
    expect(kuenftigVorauswahl(art: 'kein_problem', befund: true, nieStumm: true, keinProblemBisher: 5), 'wie_heute');
    expect(kuenftigVorauswahl(art: 'behoben', befund: true, nieStumm: false, keinProblemBisher: 5), 'wie_heute');
    expect(kuenftigVorauswahl(art: 'kein_problem', befund: false, nieStumm: false, keinProblemBisher: 5), 'wie_heute');
  });

  test('Anfragekörper: leere Felder fallen weg, Tage nur bei „nicht mehr melden"', () {
    expect(abschlussKoerper(art: 'behoben', ursache: ' Batterie leer ', massnahme: '', kuenftig: 'wie_heute'),
        {'ergebnis': {'art': 'behoben', 'ursache': 'Batterie leer'}, 'kuenftig': {'art': 'wie_heute'}});
    expect(abschlussKoerper(art: 'kein_problem', text: 'Herbst', kuenftig: 'stumm', tage: 90),
        {'ergebnis': {'art': 'kein_problem', 'text': 'Herbst'}, 'kuenftig': {'art': 'stumm', 'tage': 90}});
  });

  Future<Map<String, dynamic>?> oeffne(WidgetTester t, Map<String, dynamic> v) async {
    Map<String, dynamic>? gesendet;
    await t.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (ctx) => TextButton(onPressed: () => zeigeVorgang(ctx, v: v, schritte: const [], aufMeldung: (_) {},
        json: (pfad, {methode = 'GET', koerper}) async { gesendet = koerper; return {'ok': true}; }), child: const Text('auf'))))));
    await t.tap(find.text('auf'));
    await t.pumpAndSettle();
    return gesendet;
  }

  testWidgets('Befund-Vorgang: „Kein Problem" → „Und künftig?" mit Vorschlag vorausgewählt, Abschließen sendet beides', (t) async {
    Map<String, dynamic>? gesendet;
    await t.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (ctx) => TextButton(onPressed: () => zeigeVorgang(ctx,
        v: {'id': 'v1', 'titel': 'Hausbatterie: SoC 47 %', 'status': 'offen', 'befund': {'quelle': 'energie', 'gegenstand': 'hausbatterie:baseline'}, 'nieStumm': false, 'keinProblemBisher': 2},
        schritte: const [], aufMeldung: (_) {}, json: (pfad, {methode = 'GET', koerper}) async { gesendet = koerper; return {'ok': true, 'regel': 'Hausbatterie: nicht melden bis 11.11.'}; }), child: const Text('auf'))))));
    await t.tap(find.text('auf'));
    await t.pumpAndSettle();
    expect(find.text('Und künftig, wenn dieser Befund wieder auftritt?'), findsNothing);
    final abschliessen = find.widgetWithText(FilledButton, 'Abschließen');
    expect(t.widget<FilledButton>(abschliessen).onPressed, isNull); // erst nach „Was war es?"
    await t.tap(find.text('Kein Problem'));
    await t.pumpAndSettle();
    expect(find.textContaining('Alfreds Vorschlag'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextField, 'Warum ist es kein Problem?'), 'Herbst, wenig PV');
    await t.tap(abschliessen);
    await t.pumpAndSettle();
    expect(gesendet, {'ergebnis': {'art': 'kein_problem', 'text': 'Herbst, wenig PV'}, 'kuenftig': {'art': 'stumm', 'tage': 30}});
  });

  testWidgets('Entscheidungskarte: Lage, Frage, Optionen, Vorschlag; Klick füllt den Abschluss vor', (t) async {
    await oeffne(t, {'id': 'v9', 'titel': 'Temp Terrasse', 'status': 'offen', 'ziel': 'ZIEL-ALT', 'befund': {'quelle': 'sensorbatterien', 'gegenstand': 'x'}, 'nieStumm': false,
      'incident': {'id': 'abcd1234-ef', 'titel': 'Sensoren', 'status': 'open'},
      'karte': {'lage': 'LAGE', 'frage': 'FRAGE?', 'vorschlag': 'VORSCHLAG', 'optionen': [{'text': 'Der Sensor ist bewusst weg', 'art': 'kein_problem', 'kuenftig': 'stumm'}, {'text': 'Nur Text'}],
        'diagnose': {'text': 'Batterie leer', 'sicherheit': 'mittel', 'belege': ['3 % am 14.12.']}}});
    for (final s in ['LAGE', 'FRAGE?', 'VORSCHLAG', 'Nur Text']) { expect(find.text(s), findsOneWidget); }
    expect(find.textContaining('abcd1234'), findsOneWidget);
    expect(find.textContaining('3 % am 14.12.'), findsOneWidget);
    expect(find.text('ZIEL-ALT'), findsNothing);
    await t.ensureVisible(find.widgetWithText(OutlinedButton, 'Der Sensor ist bewusst weg'));
    await t.tap(find.widgetWithText(OutlinedButton, 'Der Sensor ist bewusst weg'));
    await t.pumpAndSettle();
    expect(t.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Kein Problem')).selected, isTrue);
    expect(t.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Nicht mehr melden')).selected, isTrue);
    expect(find.widgetWithText(TextField, 'Der Sensor ist bewusst weg'), findsOneWidget);
  });

  testWidgets('1.95.0 — Möglichkeit wählen zeigt die Folge; „So machen“ sendet nur den Text, ein Auftrag geht in den Chat', (t) async {
    final gesendet = <Map<String, dynamic>>[]; final meldungen = <String>[]; String? chat;
    final v = {'id': 'v7', 'titel': 'MacBook getrennt', 'status': 'offen', 'befund': {'quelle': 'geraete', 'gegenstand': 'x'}, 'nieStumm': false,
      'karte': {'lage': 'L', 'frage': 'F?', 'vorschlag': 'V', 'optionen': [
        {'text': 'Selten benutzt', 'art': 'kein_problem', 'kuenftig': 'stumm', 'folge': 'Schließt den Vorgang und meldet das 30 Tage nicht mehr.'},
        {'text': 'Untersuchen lassen', 'auftrag': 'Untersuche bitte, nur lesend.', 'folge': 'Übernimmt den Auftrag in den Chat. Du schickst ihn selbst ab.'},
        {'text': 'Nur Hinweis'}]}};
    await t.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (ctx) => TextButton(onPressed: () => zeigeVorgang(ctx, v: v, schritte: const [], aufMeldung: meldungen.add, aufNachfragen: (s) => chat = s,
        json: (pfad, {methode = 'GET', koerper}) async { gesendet.add(koerper!); return {'ok': true, 'regel': 'MacBook: nicht melden bis 24.01.'}; }), child: const Text('auf'))))));
    Future<void> tippe(Finder f) async { await t.ensureVisible(f); await t.tap(f); await t.pumpAndSettle(); }
    await tippe(find.text('auf'));
    expect(find.text('So machen'), findsNothing);
    expect(find.widgetWithText(OutlinedButton, 'Nur Hinweis'), findsNothing);
    await tippe(find.widgetWithText(OutlinedButton, 'Selten benutzt'));
    expect(find.textContaining('30 Tage nicht mehr'), findsOneWidget);
    expect(gesendet, isEmpty); // Wählen allein führt nichts aus
    await tippe(find.text('So machen'));
    expect(gesendet, [{'aktion': 'option', 'option': 'Selten benutzt'}]);
    expect(meldungen.single, contains('Regel: MacBook'));
    await tippe(find.text('auf'));
    await tippe(find.widgetWithText(OutlinedButton, 'Untersuchen lassen'));
    expect(find.text('Untersuche bitte, nur lesend.'), findsOneWidget);
    await tippe(find.text('In den Chat übernehmen'));
    expect(chat, 'Untersuche bitte, nur lesend.');
    expect(gesendet.length, 1);
  });

  testWidgets('1.96.0 — „macht Alfred selbst“ nur bei erlaubten Möglichkeiten; Nachfragen öffnet das Gespräch zum Vorgang, sonst den Chat', (t) async {
    final gesendet = <Map<String, dynamic>>[]; final chat = <String>[]; final faeden = <(String, String?)>[]; var alt = false;
    final v = {'id': 'v8', 'titel': 'Licht', 'status': 'offen', 'befund': {'quelle': 'licht', 'gegenstand': 'x'},
      'karte': {'lage': 'L', 'frage': 'F?', 'vorschlag': 'V', 'optionen': [
        {'text': 'Ja, künftig nicht melden', 'art': 'kein_problem', 'kuenftig': 'stumm', 'folge': 'Schließt.'},
        {'text': 'Untersuchen lassen', 'auftrag': 'Nur lesend.', 'standard': true, 'folge': 'Übernimmt den Auftrag.'}]}};
    await t.pumpWidget(MaterialApp(home: Scaffold(body: Builder(builder: (ctx) => TextButton(onPressed: () => zeigeVorgang(ctx, v: v, schritte: const [], aufMeldung: (_) {}, aufNachfragen: chat.add, aufGespraech: (f, e) => faeden.add((f, e)),
        json: (pfad, {methode = 'GET', koerper}) async {
          gesendet.add(koerper!);
          if (koerper['aktion'] == 'gespraech') { if (alt) throw Exception('HTTP 400'); return {'ok': true, 'faden': 'v-12345678'}; }
          return {'ok': true, 'regel': 'R', 'auftrag': 'Nur lesend.'};
        }), child: const Text('auf'))))));
    Future<void> tippe(Finder f) async { await t.ensureVisible(f); await t.tap(f); await t.pumpAndSettle(); }
    await tippe(find.text('auf'));
    await tippe(find.widgetWithText(OutlinedButton, 'Ja, künftig nicht melden'));
    expect(find.byType(CheckboxListTile), findsNothing);
    await tippe(find.widgetWithText(OutlinedButton, 'Untersuchen lassen'));
    expect(t.widget<CheckboxListTile>(find.byType(CheckboxListTile)).value, isFalse);
    await tippe(find.byType(CheckboxListTile));
    await tippe(find.text('In den Chat übernehmen'));
    expect(gesendet, [{'aktion': 'option', 'option': 'Untersuchen lassen', 'standard': true}, {'aktion': 'gespraech'}]);
    expect(faeden, [('v-12345678', 'Nur lesend.')]);
    await tippe(find.text('auf'));
    await tippe(find.text('Nachfragen'));
    expect(faeden.last, ('v-12345678', null));
    expect(chat, isEmpty);
    alt = true;
    await tippe(find.text('auf'));
    await tippe(find.text('Nachfragen'));
    expect(chat.single, contains('Licht'));
  });

  testWidgets('Sicherheitsbefund: „Nicht mehr melden" gesperrt; Vorgang ohne Befund: kein „Und künftig?"', (t) async {
    await oeffne(t, {'id': 'v2', 'titel': 'Rauch Gang', 'status': 'offen', 'befund': {'quelle': 'haus', 'gegenstand': 'haus:rauch:x'}, 'nieStumm': true, 'keinProblemBisher': 5});
    await t.tap(find.text('Kein Problem'));
    await t.pumpAndSettle();
    expect(t.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Nicht mehr melden')).onSelected, isNull);
    await t.tap(find.text('Abbrechen'));
    await t.pumpAndSettle();
    await oeffne(t, {'id': 'v3', 'titel': 'E-Mail beantworten', 'status': 'offen'});
    await t.tap(find.text('Behoben'));
    await t.pumpAndSettle();
    expect(find.widgetWithText(TextField, 'Ursache'), findsOneWidget);
    expect(find.text('Und künftig, wenn dieser Befund wieder auftritt?'), findsNothing);
  });
}

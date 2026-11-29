# Dynamisch energieoverzicht voor Home Assistant

Dit pakket bevat de centrale verbruikerregistratie, kwaliteitsbewaking en de gedeelde berekeningsmodule voor een dynamisch energieoverzicht. **De visuele Lovelace-kaart is nog niet inbegrepen.** Het is een kandidaat voor de berekeningsfase, geen afgerond energiedashboard.

De integratie gebruikt bestaande meters en Recorder. Ze stuurt geen stekkers, batterijen of laadpaal aan en maakt geen tweede energiedatabase. Alle numerieke balansberekeningen staan eenmaal in frontend/src/data; de Python-integratie bewaart uitsluitend metadata en waargenomen kwaliteitsintervallen.

## Vereisten en installatie

Getest tegen Home Assistant Core 2026.10.4, Python 3.14.9 en Node 24.22.3. HACS vereist een openbaar toegankelijke, passend opgebouwde GitHub-repository. De kandidaat moet eerst beoordeeld en gepubliceerd worden; een lokaal ZIP-bestand is geen bewijs van een geslaagde HACS-installatie.

Na publicatie: voeg de goedgekeurde repository in HACS toe als integratie, installeer de vastgezette versie en plan een eventuele HA-herstart afzonderlijk. Via MCP kunnen HACS-installatie en verdere configuratie worden uitgevoerd. Er is geen SSH-verbinding of netwerkshare nodig voor deze route.

Maak eenmaal een label, bijvoorbeeld energy_consumer. Voeg daarna via Instellingen → Apparaten en diensten de integratie Dynamisch energieoverzicht toe. Kies:

- Alle-tarieven energietellers voor netimport en netexport.
- De werkelijke zonneproductieteller en bijbehorend vermogen.
- Per batterij de afzonderlijke laad- en ontlaadteller en het gesigneerde vermogen; positief betekent laden.
- Het label waarmee huishoudelijke verbruikers worden geregistreerd.

Alle bronnen moeten dezelfde fysieke AC-netaansluiting beschrijven. Een lege batterijlijst betekent expliciet dat geen opslag in de balans is opgenomen. Vermeng geen AC- en DC-metingen en gebruik netexport nooit als zonneproductie.

## Een nieuwe energiemeter toevoegen

1. Koppel de meter via zijn normale integratie, bijvoorbeeld Zigbee2MQTT.
2. Controleer dat energie als Wh/kWh/MWh met state_class total of total_increasing beschikbaar is.
3. Geef de energiesensor het gekozen label.
4. De integratie registreert een vaste identiteit, kleur en conservatief meetbegin.
5. Een vermogenssensor wordt alleen automatisch gekoppeld wanneer die op hetzelfde fysieke apparaat ondubbelzinnig is. Kies bij meerdere kandidaten eenmaal de juiste sensor via de integratieopties.

Het dashboard behoeft later geen afzonderlijke kaartwijzigingen. Een metergroep blijft één gemeten groep; de apparatuur daarbinnen wordt niet geschat. Lege/reservemeters hoeven niet als apparaten geregistreerd te worden.

Het meetbegin is standaard de eerste geaccepteerde registratiebaseline. Eerdere metingen kunnen alleen via de beheeroptie met een expliciet onderbouwde meetbegindatum worden gekoppeld. Geen terugwerkende consumptie wordt verzonnen. Kwaliteit van vóór het begin van de waarnemer wordt daardoor niet alsnog bewezen.

## Identiteit, kleuren, overlap en vervanging

De centrale registratie bewaart identiteit, kleur en historische meterbindingen. Hernoemen volgt het HA-register. Bij vervangen moet de nieuwe meter expliciet aan dezelfde logische verbruiker worden gekoppeld; tellers van verschillende meters worden nooit rechtstreeks afgetrokken. HA Recorder verzorgt de native historie-/statistiekmigratie bij een reguliere entity-rename; de integratie herschrijft geen Recorder-gegevens.

Dubbele fysieke meetscopes en cyclische ouders worden geweigerd. Onafhankelijke kanalen in een meerkanaalsmeter kunnen centraal met een onderbouwde scope worden geregistreerd. Een inclusieve ouder en de kinderen worden door het rekenmodel in exclusieve delen verdeeld.

Wordt dezelfde stekker voor een andere fysieke verbruiker gebruikt, sluit dan eerst de oude registratie en kies bij handmatige registratie expliciet een nieuwe fysieke verbruiker. Die krijgt een eigen identiteit en baseline; de historie van het oude apparaat blijft apart.

Een labelgestuurde verbruiker stopt met toewijzen vanaf het verwijderen van het label of uitschakelen van de registratie. Oudere bindings-/kleurgegevens blijven bewaard. Handmatige registratie/vervanging wordt centraal beheerd en is niet afhankelijk van het label van een oude meter.

## Berekeningen en kwaliteit

Woningverbruik = netimport + zonneproductie + batterijontlading − netexport − batterijlading.

Niet toegewezen = woningverbruik − de niet-overlappende gemeten toewijzingen. EV-laden zit eenmaal in het woningverbruik; laden van een thuisbatterij is opslag. Beide batterijen worden eerst afzonderlijk op richting gesplitst.

Historische waarden zijn kWh per uitgelijnd interval; live vermogen is W. Eenheden worden gecontroleerd en van Wh/kWh/MWh of W/kW omgezet. Significante negatieve restwaarden blijven zichtbaar. Er is geen standaard fysiek tolerantiepercentage dat meetproblemen verbergt.

Native statistieken worden gebundeld en begrensd opgevraagd. Een ontbrekend uur wordt geen nul en een uurtotaal wordt niet als gemeten kwartierdata verdeeld. Bij gaten blijft het volledige periodesaldo onbekend; een eventueel bekend subtotaal wordt afzonderlijk als gedeeltelijk resultaat aangeboden.

De laatste-uurkaart gebruikt loadLatestRolling: precies twaalf volledige vijfminutenstatistieken met hetzelfde eindtijdstip voor alle actieve meters. Het is een voortschrijdend venster van 3600 seconden, onafhankelijk van de gekozen historische periode. De teruggegeven dataThrough/lagMs moeten als “gegevens t/m” en gegevensleeftijd zichtbaar blijven: dit is geen claim dat de meting exact tot nu loopt. De maximale toegestane achterstand is standaard tien minuten; ontbrekende, ongeldige of te oude statistieken leveren onbekend op. Een gat wordt niet overgeslagen om een oudere winnaar te tonen. De bronkeuze volgt de temporele bronbindingen; een vervangen meter remt het eindtijdstip niet onterecht af.

largest.complete beschrijft uitsluitend numeriek complete, samenhangende geregistreerde gegevens. Alleen dan kan winner een gemeten koploper bevatten. certain blijft false bij onbekende fysieke meetprecisie of onbevestigde herkomst/beschikbaarheid; die waarschuwingen blijven zichtbaar. Verschillende geregistreerde waarden worden niet automatisch als gelijke stand behandeld omdat foutmarges onbekend zijn. Een ontbrekende verbruiker, waarnemingsgat of significante negatieve balans levert geen winnaar op.

loadRolling blijft beschikbaar als expliciete strict/estimate-grensdiagnose met smalle ruwe tellerqueries. Ontbrekende exacte grensmonsters worden in strict niet ingevuld. De optionele estimate-policy markeert aangehouden HA-standen als geschat; de dashboardmodule kiest voor volledige statistiekintervallen zonder deze eindpuntschatting.

De waarnemer houdt compacte beschikbaarheids-/validiteitsintervallen bij en slaat periodiek een checkpoint op. Een herstart of crash laat een onzeker waarnemingsgat na. Een numerieke HA-status alleen bewijst geen fysiek verse meting, vooral bij MQTT zonder individuele beschikbaarheid. Ongewijzigde last_updated/last_reported-tijden zijn ook niet automatisch bewijs van een defecte integratie. Geldige nul, onbekend en geschat blijven verschillende toestanden.

## Interfaces en rechten

De integratie levert geauthenticeerde WebSocket-commando's:

- dynamic_energy_dashboard/snapshot — registratie, bronbindingen en kwaliteit voor een tijdvenster; vereist leesrechten op alle betrokken entiteiten.
- dynamic_energy_dashboard/registry — centrale metadata wijzigen; alleen beheerders, met verwachte revisie om gelijktijdige overschrijvingen te voorkomen.
- dynamic_energy_dashboard/export — alleen beheerders; projectmetadata zonder inloggegevens.
- dynamic_energy_dashboard/restore — alleen beheerders, expliciete bevestiging en passende actuele bronidentiteiten.

De optiesflow gebruikt dezelfde centrale mutatielogica. Er zijn geen diensten voor relais-, batterij- of laadpaalbediening. Geen authenticatietokens horen in kaartconfiguratie of dit pakket.

## Backup, rollback en upgrades

Exporteer de projectmetadata vóór een upgrade of beheerwijziging. Bewaar daarnaast de bronselectie/labelkeuze en de vorige integratieversie. HA Store beheert de opslag; bewerk .storage nooit rechtstreeks.

Herstel accepteert alleen een passend schema en dezelfde bronidentiteiten, behoudt een oplopende revisie en markeert het waarnemingsgat. Bij een andere bronconfiguratie moet die eerst bewust passend worden ingesteld. Herstel wijzigt geen Recorder-metingen. Niet-ondersteunde toekomstige opslagversies worden geweigerd, niet automatisch teruggeschreven.

Een eerdere codeversie is alleen veilig met een passend metadata-schema. Bij een toekomstige schemawijziging zijn migratie- en rollbacktests nodig vóór uitrollen. Controleer HA-upgrades tegen de native historieadapter, registergebeurtenissen en opslaghelper. Een benodigde productieherstart wordt vooraf afzonderlijk afgestemd.

## Ontwikkeling en validatie

Python 3.14.9:

    python -m pip install -r requirements-test.txt
    python -m unittest discover -s tests/companion -v
    python -m pytest tests/ha tests/release -q

Node 24 en pnpm 11.15.1:

    pnpm --dir frontend install --frozen-lockfile --ignore-scripts
    pnpm --dir frontend run typecheck
    pnpm --dir frontend test

Publieke tests gebruiken fictieve meters en tijdelijke configuratiemappen. Gegevens van een daadwerkelijke installatie worden niet in het publicatiepakket opgenomen. CI bevat een Linux-controle; een aangemaakt workflowbestand is nog geen uitgevoerde of geslaagde CI-run.

De pakketteringscontrole en lokale API-tests vervangen geen productievalidatie van de fysieke meetgrenzen, tellerprecisie, beschikbaarheid en queryprestaties. De dashboardfase begint pas na afzonderlijke goedkeuring van de berekeningslaag.


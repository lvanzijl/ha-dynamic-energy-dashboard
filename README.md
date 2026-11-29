# Dynamisch energieoverzicht voor Home Assistant

Dit pakket bevat de centrale verbruikerregistratie, kwaliteitsbewaking, gedeelde berekeningsmodule en een aparte Lovelace-kaart voor het energieoverzicht. **De frontend is gecontroleerd in de ingelogde Home Assistant-interface op desktop- en gesimuleerde tabletformaten.** De eerder gepubliceerde v0.1.0 bevat alleen de companion; een bronbestand of geslaagde rekentest is geen bewijs van afgeronde visuele acceptatie.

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

Het dashboard behoeft geen afzonderlijke kaartwijzigingen. Een metergroep blijft één gemeten groep; de apparatuur daarbinnen wordt niet geschat. Lege/reservemeters hoeven niet als apparaten geregistreerd te worden.

Het meetbegin is standaard de eerste geaccepteerde registratiebaseline. Eerdere metingen kunnen alleen via de beheeroptie met een expliciet onderbouwde meetbegindatum worden gekoppeld. Geen terugwerkende consumptie wordt verzonnen. Kwaliteit van vóór het begin van de waarnemer wordt daardoor niet alsnog bewezen.

## Identiteit, kleuren, overlap en vervanging

De centrale registratie bewaart identiteit, kleur en historische meterbindingen. Hernoemen volgt het HA-register. Bij vervangen moet de nieuwe meter expliciet aan dezelfde logische verbruiker worden gekoppeld; tellers van verschillende meters worden nooit rechtstreeks afgetrokken. HA Recorder verzorgt de native historie-/statistiekmigratie bij een reguliere entity-rename; de integratie herschrijft geen Recorder-gegevens.

Dubbele fysieke meetscopes en cyclische ouders worden geweigerd. Onafhankelijke kanalen in een meerkanaalsmeter kunnen centraal met een onderbouwde scope worden geregistreerd. Een inclusieve ouder en de kinderen worden door het rekenmodel in exclusieve delen verdeeld.

Wordt dezelfde stekker voor een andere fysieke verbruiker gebruikt, sluit dan eerst de oude registratie en kies bij handmatige registratie expliciet een nieuwe fysieke verbruiker. Die krijgt een eigen identiteit en baseline; de historie van het oude apparaat blijft apart.

Een labelgestuurde verbruiker stopt met toewijzen vanaf het verwijderen van het label of uitschakelen van de registratie. Oudere bindings-/kleurgegevens blijven bewaard. Handmatige registratie/vervanging wordt centraal beheerd en is niet afhankelijk van het label van een oude meter.

## Tijdsblokken in het dashboard

Historie toont vijf samenvattingen, de verbruiksgrafiek, energiebalans, verdeling, ranglijst en autoverbruik voor dezelfde geselecteerde periode. De kop vermeldt de kalenderdagen en exacte grenzen in de Home Assistant-tijdzone; bij meerdaagse perioden staat expliciet wanneer vandaag is inbegrepen.

Nu · live toont uitsluitend actuele vermogens, batterijpercentages en laadstatus. Vaste dagtotalen staan niet tussen deze actuele waarden. Laatste 60 minuten heeft een eigen blok met de werkelijke begin- en eindtijd van het beschikbare statistiekvenster. Deze twee blokken volgen de historische periodekeuze niet.

## Berekeningen en kwaliteit

Woningverbruik = netimport + zonneproductie + batterijontlading − netexport − batterijlading.

Overig verbruik = woningverbruik − de niet-overlappende gemeten toewijzingen. EV-laden zit eenmaal in het woningverbruik; laden van een thuisbatterij is opslag. Beide batterijen worden eerst afzonderlijk op richting gesplitst.

De legenda deelt kleuren en labels met de grafiek en tooltip. Overig verbruik is grijs. Verdeling onbekend is amber met arcering: het huishoudtotaal is bekend, maar verbruikersmetingen ontbreken. Dit is geen bevestigd overig verbruik. Een rode streep markeert ontbrekende of tegenstrijdige intervalgegevens; de afzonderlijke waarschuwing is geen verbruikscategorie. Totaal huishouden is een witte lijn met een eigen legendaknop. Verborgen verbruikers blijven als afzonderlijk gearceerd totaal in de stapel staan. Een reeks met nul of onbekende metingen krijgt een expliciete status in de legenda; een nulreeks heeft geen zichtbaar energieoppervlak. Bestaande verbruikerskleuren wijzigen niet.

Historische waarden zijn kWh per uitgelijnd interval; live vermogen is W. Eenheden worden gecontroleerd en van Wh/kWh/MWh of W/kW omgezet. Significante negatieve restwaarden blijven zichtbaar. Er is geen standaard fysiek tolerantiepercentage dat meetproblemen verbergt.

Native statistieken worden gebundeld en begrensd opgevraagd. Een ontbrekend uur wordt geen nul en een uurtotaal wordt niet als gemeten kwartierdata verdeeld. Bij gaten blijft het volledige periodesaldo onbekend; een eventueel bekend subtotaal wordt afzonderlijk als gedeeltelijk resultaat aangeboden.

Verdeling en ranglijst hergebruiken de geldige intervaldelen uit de verbruiksgrafiek. Een apparaat met een meetgat behoudt zijn bekende subtotaal met meetdekking; ontbrekende toewijzing blijft een apart gearceerd segment Verdeling onbekend. Alleen intervallen met bekend huishoudverbruik dragen bij aan deze gedeelde verdeling en percentages. Conflicterende positieve huishoudintervallen worden niet aan apparaten of bevestigd overig verbruik toegewezen; negatieve restwaarden blijven als waarschuwing met bedrag zichtbaar. Een negatief huishoudinterval verhindert een positieve donutweergave.

De definitieve laatste-uurwinnaar blijft volledige, vergelijkbare gegevens vereisen. Bij een onvolledig uur kan de kaart Hoogste gemeten verbruik tonen: uitsluitend het hoogste beschikbare subtotaal, met werkelijk gemeten minuten en de melding dat de vergelijking onvolledig is. Dit is geen volledige uurmeting; een andere verbruiker kan hoger zijn. Er wordt daarbij geen aandeel van een onbekend volledig uurtotaal getoond en er worden geen ontbrekende minuten aangevuld.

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

## Frontend plaatsen en gebruiken

De kaart staat in `frontend/dist/dynamic-energy-dashboard.js`. De frontend gebruikt Canvas en SVG en heeft geen runtimebibliotheek, CDN, los backend of database nodig. Node is alleen nodig voor ontwikkeling. De build ondersteunt uitsluitend de gebruikte statische, benoemde relatieve imports. Bouw met de vastgezette Node-versie; de CI controleert of het meegeleverde bestand overeenkomt.

Plaats dit bestand als lokale Home Assistant-module onder `/local/` of registreer de volledige inhoud via de MCP-resourcefunctie als inline module. Die route is getest met ongeveer 95 kB; de oudere generieke guide noemt nog 24 kB, terwijl de actuele resourcetool ongeveer 128 kB ondersteunt. Een inline module vereist dat een eventuele proxy `data:` scripts toestaat. Gebruik bij een lokale bestandsresource een nieuwe versiequery na wijzigingen en herlaad de browser volledig.

Maak een aparte dashboardview van type `panel` met één kaart:

```yaml
type: custom:dynamic-energy-dashboard
entry_id: <config-entry-id-van-de-centrale-integratie>
```

Het enige verplichte kaartargument is de centrale configuratie-entry. Entiteiten of individuele verbruikers staan niet in de kaartconfiguratie. Een EV-verbruiker krijgt centraal categorie `ev`; dan verschijnt dezelfde gemeten toewijzing in de EV-samenvatting en apparatuurstatus. Laadtoestand wordt per batterij op hetzelfde HA-apparaat opgezocht. Een ondubbelzinnige laadpaalstatus wordt op hetzelfde apparaat gevonden; ontbrekende optionele gegevens blijven onbekend.

Alle historische onderdelen delen één periode en dezelfde uitgelijnde dataset. Vandaag/gisteren gebruiken kwartieren uit vijfminutenstatistieken, zeven dagen uurintervallen en langere periodes dagintervallen. Recente nog niet afgesloten grove intervallen worden opgebouwd uit echte vijfminutenstatistieken. Geen uurtotaal wordt naar fictieve kwartieren verdeeld. Een datumbereik is inclusief de gekozen einddatum in de lokale HA-tijdzone; toekomstige eindpunten worden begrensd op beschikbare, afgesloten intervallen.

De grafiek ondersteunt balken/vlakken, zoomen, legenda en gezamenlijke intervaldetails. Tik op een interval voor vastgezette, scrollbare details en gebruik Sluiten (of tik nogmaals op hetzelfde interval); gebruik op een toetsenbord pijltjestoetsen en Escape. Verborgen gemeten reeksen blijven als afzonderlijke gemeten groep in de stapeling aanwezig. Onbekende toewijzing wordt expliciet onderscheiden van niet toegewezen verbruik. Een onvolledige of negatieve verdeling krijgt geen misleidende donut. Een numeriek sluitende periodeverdeling kan wel worden getoond wanneer een onderliggend interval een afwijking heeft; de waarschuwing blijft zichtbaar en het ongeldige interval wordt niet als geldige stapeling getekend. Alleen de bestaande afrondingstolerantie van 1e-9 maal de schaal wordt gebruikt; er wordt geen fysieke meetfoutmarge aangenomen.

Bij een ontbrekend huishoudinterval verschijnt alleen een als zodanig benoemd subtotaal van de bekende intervallen. Bron-/verbruikertotalen in die verdeling volgen dezelfde intervallen. De laatste-uurkaart, actuele stromen, huidige SoCs en apparatuurdagtotalen blijven onafhankelijk van de historische periode. Een meter die halverwege een statistiekinterval begint kan dat interval onvolledig maken; de kaart verzint geen beginstand of verdeling voor het ontbrekende deel.

De minuutcontrole en statistiekcache begrenzen Recorder-verkeer; live HA-statuswijzigingen starten geen historische query. Een onzichtbare tab/view stopt de periodieke controles. Registratiewijzigingen verversen de dataset en optionele apparatuurkoppelingen. Elke meetonzekerheid blijft in de kwaliteitsdetails staan.

## Backup, rollback en upgrades

Exporteer de projectmetadata vóór een upgrade of beheerwijziging. Bewaar daarnaast de bronselectie/labelkeuze en de vorige integratieversie. HA Store beheert de opslag; bewerk .storage nooit rechtstreeks.

Bewaar voor een frontendwijziging ook de aparte dashboardconfiguratie, resource-ID en oude module-inhoud. Rollback verwijdert uitsluitend het nieuwe dashboard en zijn resource of zet die resource terug naar de vorige inhoud. Een backend-herinstallatie of Recorder-herstel is daarvoor niet nodig. Test het laden van de bestaande dashboards na een wijziging aan de globale resourcelijst.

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
    pnpm --dir frontend run build
    pnpm --dir frontend test

Publieke tests gebruiken fictieve meters en tijdelijke configuratiemappen. Gegevens van een daadwerkelijke installatie worden niet in het publicatiepakket opgenomen. CI bevat een Linux-controle; een aangemaakt workflowbestand is nog geen uitgevoerde of geslaagde CI-run.

De pakketteringscontrole en lokale API-tests vervangen geen productievalidatie van de fysieke meetgrenzen, tellerprecisie, beschikbaarheid en queryprestaties. De dashboardfase vereist afzonderlijke goedkeuring van de berekeningslaag; visuele acceptatie blijft een aparte controle.


Visuele controle omvat periodewissels, eigen datumbereik, legenda, balken/vlakken, zoom, toetsenborddetails, sluiten van details, standaard laden na herladen en behoud van de bestaande dashboards. Bedieningsdoelen zijn minimaal 44 px. Er is geen fysieke tablet-touchtest of onafhankelijke meterijking uitgevoerd. Volledige HTTP/WebSocket-netwerkprofilering is niet aangetoond; er waren geen waargenomen browserconsolefouten tijdens de controles.

Als voor een oudere dag helemaal geen vijfminutenstatistieken meer beschikbaar zijn, probeert de gedeelde loader de behouden uurstatistieken. De kaart vermeldt dan uurintervallen. Ontbrekende delen blijven onbekend; uren worden nooit tot fictieve kwartieren verdeeld.

## Autoherkenning bij een Peblar

Vanaf companionversie 0.2.0 kan een geregistreerde EV-verbruiker een verdeling per laadpas tonen. Open de opties van de energie-integratie, kies de EV-verbruiker en **Auto koppelen via laadsessie**. Vul een geldig sessienummer uit de recente laadgeschiedenis en de gewenste autonaam in. Gebruik voor elke auto een eigen pas en koppel elke pas afzonderlijk. Opnieuw koppelen van dezelfde pas wijzigt alleen de naam. **Autokoppeling verwijderen** verwijdert de koppeling uit dit dashboard, zonder een pas op de laadpaal te verwijderen of te autoriseren.

De kaart toont de huidige open sessie, een verdeling voor de geselecteerde periode en autodetails onder EV in de grafiektooltip. Het gemeten laadpaalverbruik blijft één onderdeel van het huishouden. De autoverdeling wordt daarbinnen berekend; zij creëert geen extra energiebronnen, verbruikers of Recorder-tellers. Auto onbekend is gemeten EV-energie waarvoor de auto niet eenduidig vaststaat, en verschilt van Overig verbruik in het huishouden. Een pas identificeert de gekozen koppeling, niet het voertuig zelf: een andere auto met dezelfde pas krijgt dezelfde naam. Merk, model, kenteken en SoC worden hiermee niet vastgesteld.

De backend leest alleen `meter_history` via de al aangemelde native Peblar-integratie. De kaart ontvangt sessienummers, grenzen, validatiestatus en interne autoverwijzingen. Ruwe pascodes verlaten deze adapter niet; opgeslagen koppelingen gebruiken een installatiegebonden HMAC. Behandel metadata-exporten als privé en behoud de salt samen met de koppelingen bij herstel. De adapter gebruikt de integratiespecifieke `runtime_data.authorization_coordinator.peblar`-structuur, getest tegen HA 2026.10.4 / het peblar 2.1.0-clientcontract. Dit is een geïsoleerde compatibiliteitsafhankelijkheid; een gewijzigde structuur geeft Autoherkenning niet beschikbaar in plaats van een geschatte toewijzing.

Companionversie 0.2.1 verwerkt ook gefilterde sessies met een langere lijst controlemarkeringen voor de volledige laadpaalhistorie. Als de lijsten niet uitlijnen, wordt alleen een globaal schoon antwoord zonder enige corrupte markering als geldig beschouwd. Bij een corrupte markering blijft de selectie ongeldig voor autotoewijzing; de adapter gokt niet welke markering bij welke sessie hoort. Dit corrigeert de te strikte lengtecontrole van0.2.0.

De gedeelde frontendberekening kent volledige, geldige energie-intervallen binnen één bekende sessie rechtstreeks toe. Vanaf0.3.0 kunnen ook intervallen rond sessiestart, sessie-einde en paswissels worden verdeeld met de echte cumulatieve sessiegrensstanden. De backend levert de ruwe gehele `startCounter`/`endCounter` in expliciete `counterUnit: mWh`; hij berekent geen energieverdeling. Bij een open sessie is de eindgrens onbekend, ook wanneer de laadpaal een veranderende live teller meestuurt.

De frontend leest aanvullend alleen voor EV de native statistiekvelden `state` en `change`, met één voorafgaand interval voor de beginstand. De native Peblar-Wh-teller kapt de fijnere mWh-stand af op gehele Wh: `floor(mWh / 1000) / 1000` levert de vergelijkbare kWh-stand. Dit is gegevensrepresentatie, geen aangenomen fysieke meettolerantie. Het verschil tussen de onbewerkte begin- en eindstand moet aansluiten op de bestaande intervalenergie. Het resetgecorrigeerde statistiekveld `sum` heeft een andere oorsprong en wordt nooit direct van een sessiemeterstand afgetrokken.

Sessies moeten geldig, chronologisch en zonder tijdsoverlap zijn. Grensstanden moeten binnen het interval passen en monotoon oplopen. Alleen de bewezen tellersegmenten worden aan bekende auto's toegewezen; groei buiten die segmenten blijft Auto onbekend. Ontbrekende grenzen, resets, tegenstrijdige standen, onbekende passen en ontbrekende gegevens worden niet naar rato van tijd geschat. Bij een oudere backend zonder grensstanden blijft de eerdere conservatieve toewijzing bruikbaar. Elke autoverdeling moet exact bij het bestaande EV-subtotaal aansluiten binnen uitsluitend numerieke afronding; huishouden en restverbruik worden niet veranderd.

Vandaag/gisteren gebruiken hiervoor EV-vijfminutenstatistieken; langere perioden EV-uurstatistieken met de werkelijk gemeten vijfminutenstaart. Het voorafgaande interval wordt uitsluitend voor de grensstand gebruikt en niet als extra energie meegeteld; de uurreeks en de staart overlappen niet. Verzoeken zijn begrensd en gecachet via dezelfde native adapter. Huishoud- en EV-meetgaten blijven onbekend. De huidige autonaam vereist één geldige open sessie en een succesvolle lezing van hoogstens twee minuten oud.

Sessielezingen zijn begrensd tot 400 dagen per aanvraag, stukken van hoogstens 31 dagen, 5.000 sessies en acht cache-items. Recente lezingen worden 60 seconden gedeeld, oudere lezingen 15 minuten. De huidige meterbinding begrenst de geschiedenis; zeven dagen vóór de zoekgrens worden meegenomen voor reeds begonnen sessies. Sessies die nog eerder begonnen, niet bewaard werden of bij een vervangen meter horen, kunnen onbekend blijven. Energie die al vóór registratie van de EV-meter onbekend was, wordt niet achteraf verzonnen.

Een update van de Python-integratie vereist een Home Assistant-herstart; alleen de config-entry herladen laadt gewijzigde Python-modules niet opnieuw. Maak vóór uitrollen een metadata-export en een kopie van de bestaande kaartresource. Rollback gebruikt de vorige HACS-codeversie, een afzonderlijk afgestemde herstart en de oude kaartresource. De opslagvorm blijft schema 1; oude exports zonder `vehicles` laden met een lege autolijst. Na rollback naar 0.1.0 kan een metadata-schrijfactie autokoppelingen verwijderen, dus bewaar de 0.2.0-export afzonderlijk. Herstel van metadata gebeurt uitsluitend via de integratie-API, nooit via een directe `.storage`-bewerking.

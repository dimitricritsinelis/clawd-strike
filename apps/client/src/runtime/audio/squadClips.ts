// Offset and padded duration in milliseconds for calls.mp3.
// Keep these cuts paired with assets/source/audio/squad-calls.provenance.json.
export const squadClips = {
  A: {
    contact: [[0, 1157], [1157, 943]], // Enemy spotted! / Eyes on!
    fire: [[4560, 1141], [5701, 1043]], // Open fire! / Keep firing!
    push: [[8948, 802], [9750, 1176]], // Moving up! / Stay close!
    flank: [[13328, 1085], [14413, 1183]], // Going around! / Cut him off!
    reload: [[17576, 992], [18568, 1093]], // Reloading! / Changing mag!
    lost: [[22536, 1101], [23637, 1034]], // Lost him! / No visual!
    down: [[26769, 1105], [27874, 1160]], // Man down! / We lost one!
    pressure: [[31107, 1125], [32232, 974]], // Taking fire! / I’m pinned!
    search: [[35457, 1384], [36841, 1055]], // Check the corners! / Spread out!
    fountain: [[40628, 1288]], // At the fountain!
    gate: [[42990, 1193]], // One at the gate!
    leftArch: [[45339, 1832]], // Left arch! Left arch!
    stalls: [[49023, 1247]], // Check the stalls!
    running: [[51557, 1067]], // He’s running!
    covering: [[53721, 980]], // I’ve got you!
    whichSide: [[55775, 948]], // Which side?
    takeLeft: [[57711, 1253]], // I’ll take left!
    stillWithMe: [[60101, 1120]], // Still with me?
    sayWhen: [[62642, 945]], // Say when!
  },
  G: {
    contact: [[2100, 1311], [3411, 1149]], // Enemy spotted! / I see him!
    fire: [[6744, 1156], [7900, 1048]], // Pin him down! / Pin him down!
    push: [[10926, 1231], [12157, 1171]], // Move, move! / Stay close!
    flank: [[15596, 1047], [16643, 933]], // Cut him off! / Flanking!
    reload: [[19661, 1229]], // Reloading!
    dry: [[20890, 1646]], // I’m dry! Cover me!
    lost: [[24671, 1001], [25672, 1097]], // Lost him! / Where’d he go?
    down: [[29034, 1015], [30049, 1058]], // Man down! / We lost one!
    pressure: [[33206, 1001], [34207, 1250]], // I’m hit! / Taking fire!
    search: [[37896, 1527], [39423, 1205]], // Check the corners! / Spread out!
    fountain: [[41916, 1074]], // At the fountain!
    gate: [[44183, 1156]], // One at the gate!
    leftArch: [[47171, 1852]], // Left arch! Left arch!
    stalls: [[50270, 1287]], // Check the stalls!
    running: [[52624, 1097]], // He’s running!
    covering: [[54701, 1074]], // I’ve got you!
    whichSide: [[56723, 988]], // Which side?
    rightMine: [[58964, 1137]], // Right’s mine!
    always: [[61221, 1421]], // Always, brother!
    now: [[63587, 1613]], // Now! Now! Now!
    getDown: [[65200, 935]], // Get down!
    notForLong: [[66135, 1134]], // Not for long!
  },
} as const;

// Which language a message is in, as far as the checks need to know. The truth check's time, pay, offer and
// "are you a bot" patterns read English only, so anything else must go past the user, never past autopilot.

// Scripts that are never English.
const NON_LATIN = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Thai}]/u;

const ENGLISH = new Set(
  "the a an and or but to of in on at for with from is are was were be been it its this that these i you we they he she my your our their me us them yes no not can can't will would could should do does did have has had thanks thank please hi hello sounds good works great sure what when where which who how about if so just also".split(" "),
);
// Common short words of other Latin-script languages that English text doesn't use.
const OTHER = new Set(
  [
    "der das und ist nicht ich sie wir ein eine einen mit für auf zu dem bitte danke ja nein gerne uhr können sind haben", // German
    "le les et est je vous nous une pour avec pas oui merci bonjour être sont", // French
    "el los las y es yo usted una para con por gracias sí hola pero muy", // Spanish
    "os não você obrigado obrigada olá também", // Portuguese
    "il gli sono grazie ciao anche della", // Italian
    "het een ik niet wij dank hallo graag", // Dutch
    // Days, months and time words, so a short "Dienstag passt" can't read as English and agree to a time.
    "montag dienstag mittwoch donnerstag freitag samstag sonntag morgen januar februar märz juni juli oktober dezember",
    "lundi mardi mercredi jeudi vendredi samedi dimanche demain heure heures janvier février mars avril mai juin juillet août septembre octobre novembre décembre",
    "lunes martes miércoles jueves viernes sábado domingo mañana hora horas enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre",
    "segunda terça quarta quinta sexta amanhã janeiro fevereiro março maio junho julho setembro outubro novembro dezembro",
    "lunedì martedì mercoledì giovedì venerdì sabato domenica domani gennaio febbraio aprile maggio giugno luglio agosto settembre ottobre dicembre",
    "tak nie jest się że dla ale dzień dobry dziękuję proszę poniedziałek wtorek środa czwartek piątek sobota niedziela jutro", // Polish
    "evet hayır bir için çok teşekkürler merhaba pazartesi salı çarşamba perşembe cuma cumartesi pazar yarın saat", // Turkish
    "och det är jag inte ett på som tack hej ja måndag tisdag onsdag torsdag fredag lördag söndag imorgon", // Swedish
    "og jeg ikke på som takk tak hei hej mandag tirsdag onsdag torsdag fredag lørdag søndag lördag morgen imorgen", // Danish, Norwegian
    "minä ja ei kiitos hei maanantai tiistai keskiviikko torstai perjantai huomenna kello sopii", // Finnish
    "ano není je děkuji prosím dobrý pondělí úterý středa čtvrtek pátek zítra", // Czech
    "da nu și este mulțumesc bună luni marți miercuri joi vineri mâine ora", // Romanian
    "igen nem és köszönöm hétfő kedd szerda csütörtök péntek holnap", // Hungarian
    "maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart mei augustus",
  ]
    .join(" ")
    .split(" "),
);

// Letters English words don't use. Only in a word with a small first letter: "Łukasz" and "Søren" are people's names.
const FOREIGN_LETTER = /[ąćęłńśźżğışøåæœßőűčďěňřšťůžțșăđðþãõñüö]/u;
const LEAST_ENGLISH = 0.1; // Far under what real English has, so only one stray word like "to" isn't enough.

/**
 * Whether the checks can read it: no other script, and its common words are English ones. Short or empty text with no
 * telling words counts as English, since there's nothing in it for the checks to miss.
 */
export function readsAsEnglish(text) {
  // "EST" is New York's winter time, not French, and "Los Angeles" isn't Spanish. Only the article goes: in "El Lunes"
  // the day still counts.
  const t = String(text ?? "").replace(/\bEST\b/g, " ").replace(/\b(?:Los|Las|El|La|San|Santa|Le|Les|Des)(?=\s\p{Lu}\p{L})/gu, " ");
  if (NON_LATIN.test(t)) return false;
  const written = t.match(/\p{L}+(?:['’]\p{L}+)?/gu) ?? [];
  if (written.some((w) => /^\p{Ll}/u.test(w) && FOREIGN_LETTER.test(w))) return false;
  const words = [...new Set(written.map((w) => w.toLowerCase()))];
  const en = words.filter((w) => ENGLISH.has(w)).length;
  const other = words.filter((w) => OTHER.has(w)).length;
  if (other === 0) return en >= words.length * LEAST_ENGLISH || words.length <= 3;
  return en >= 3 * other;
}

/** A BCP 47 tag like "en", "de" or "pt-BR". */
export const languageTag = (tag) => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(String(tag ?? "").trim());

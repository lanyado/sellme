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
    "maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart mei augustus",
  ]
    .join(" ")
    .split(" "),
);

/**
 * Whether the checks can read it: no other script, and its common words are English ones. Short or empty text with no
 * telling words counts as English, since there's nothing in it for the checks to miss.
 */
export function readsAsEnglish(text) {
  const t = String(text ?? "");
  if (NON_LATIN.test(t)) return false;
  const words = t.toLowerCase().match(/\p{L}+(?:['’]\p{L}+)?/gu) ?? [];
  const en = words.filter((w) => ENGLISH.has(w)).length;
  const other = words.filter((w) => OTHER.has(w)).length;
  if (other === 0) return en > 0 || words.length <= 3;
  return en >= 3 * other;
}

/** A BCP 47 tag like "en", "de" or "pt-BR". */
export const languageTag = (tag) => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(String(tag ?? "").trim());

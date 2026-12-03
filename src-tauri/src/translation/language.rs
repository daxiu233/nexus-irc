use super::provider::LanguageTag;
use whatlang::Lang;

pub fn normalize_code(value: &str) -> String {
    let value = value.trim().replace('_', "-").to_ascii_lowercase();
    match value.as_str() {
        "zh-hans" => "zh-cn".to_string(),
        "zh-hant" => "zh-tw".to_string(),
        "nb" | "nob" => "no".to_string(),
        "iw" => "he".to_string(),
        "in" => "id".to_string(),
        "ji" => "yi".to_string(),
        _ => value,
    }
}

pub fn detect_language(text: &str) -> Option<LanguageTag> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let info = whatlang::detect(trimmed)?;
    if !info.is_reliable() && info.confidence() < 0.4 {
        return None;
    }
    Some(LanguageTag::new(iso639_1(info.lang())))
}

pub fn iso639_1(lang: Lang) -> &'static str {
    match lang {
        Lang::Epo => "eo",
        Lang::Eng => "en",
        Lang::Rus => "ru",
        Lang::Cmn => "zh",
        Lang::Spa => "es",
        Lang::Por => "pt",
        Lang::Ita => "it",
        Lang::Ben => "bn",
        Lang::Fra => "fr",
        Lang::Deu => "de",
        Lang::Ukr => "uk",
        Lang::Kat => "ka",
        Lang::Ara => "ar",
        Lang::Hin => "hi",
        Lang::Jpn => "ja",
        Lang::Heb => "he",
        Lang::Yid => "yi",
        Lang::Pol => "pl",
        Lang::Amh => "am",
        Lang::Jav => "jv",
        Lang::Kor => "ko",
        Lang::Nob => "no",
        Lang::Dan => "da",
        Lang::Swe => "sv",
        Lang::Fin => "fi",
        Lang::Tur => "tr",
        Lang::Nld => "nl",
        Lang::Hun => "hu",
        Lang::Ces => "cs",
        Lang::Ell => "el",
        Lang::Bul => "bg",
        Lang::Bel => "be",
        Lang::Mar => "mr",
        Lang::Kan => "kn",
        Lang::Ron => "ro",
        Lang::Slv => "sl",
        Lang::Hrv => "hr",
        Lang::Srp => "sr",
        Lang::Mkd => "mk",
        Lang::Lit => "lt",
        Lang::Lav => "lv",
        Lang::Est => "et",
        Lang::Tam => "ta",
        Lang::Vie => "vi",
        Lang::Urd => "ur",
        Lang::Tha => "th",
        Lang::Guj => "gu",
        Lang::Uzb => "uz",
        Lang::Pan => "pa",
        Lang::Aze => "az",
        Lang::Ind => "id",
        Lang::Tel => "te",
        Lang::Pes => "fa",
        Lang::Mal => "ml",
        Lang::Ori => "or",
        Lang::Mya => "my",
        Lang::Nep => "ne",
        Lang::Sin => "si",
        Lang::Khm => "km",
        Lang::Tuk => "tk",
        Lang::Aka => "ak",
        Lang::Zul => "zu",
        Lang::Sna => "sn",
        Lang::Afr => "af",
        Lang::Lat => "la",
        Lang::Slk => "sk",
        Lang::Cat => "ca",
        Lang::Tgl => "tl",
        Lang::Hye => "hy",
        Lang::Cym => "cy",
    }
}

pub fn display_name(code: &str) -> String {
    let normalized = normalize_code(code);
    let base = normalized.split('-').next().unwrap_or(normalized.as_str());
    match base {
        "af" => "Afrikaans",
        "am" => "Amharic",
        "ar" => "Arabic",
        "az" => "Azerbaijani",
        "be" => "Belarusian",
        "bg" => "Bulgarian",
        "bn" => "Bengali",
        "bs" => "Bosnian",
        "ca" => "Catalan",
        "cs" => "Czech",
        "cy" => "Welsh",
        "da" => "Danish",
        "de" => "German",
        "el" => "Greek",
        "en" => "English",
        "eo" => "Esperanto",
        "es" => "Spanish",
        "et" => "Estonian",
        "eu" => "Basque",
        "fa" => "Persian",
        "fi" => "Finnish",
        "fr" => "French",
        "ga" => "Irish",
        "gl" => "Galician",
        "gu" => "Gujarati",
        "he" => "Hebrew",
        "hi" => "Hindi",
        "hr" => "Croatian",
        "hu" => "Hungarian",
        "hy" => "Armenian",
        "id" => "Indonesian",
        "is" => "Icelandic",
        "it" => "Italian",
        "ja" => "Japanese",
        "jv" => "Javanese",
        "ka" => "Georgian",
        "kk" => "Kazakh",
        "km" => "Khmer",
        "kn" => "Kannada",
        "ko" => "Korean",
        "la" => "Latin",
        "lo" => "Lao",
        "lt" => "Lithuanian",
        "lv" => "Latvian",
        "mi" => "Maori",
        "mk" => "Macedonian",
        "ml" => "Malayalam",
        "mn" => "Mongolian",
        "mr" => "Marathi",
        "ms" => "Malay",
        "mt" => "Maltese",
        "my" => "Burmese",
        "ne" => "Nepali",
        "nl" => "Dutch",
        "no" => "Norwegian",
        "pa" => "Punjabi",
        "pl" => "Polish",
        "ps" => "Pashto",
        "pt" => "Portuguese",
        "ro" => "Romanian",
        "ru" => "Russian",
        "sd" => "Sindhi",
        "si" => "Sinhala",
        "sk" => "Slovak",
        "sl" => "Slovenian",
        "so" => "Somali",
        "sq" => "Albanian",
        "sr" => "Serbian",
        "sv" => "Swedish",
        "sw" => "Swahili",
        "ta" => "Tamil",
        "te" => "Telugu",
        "th" => "Thai",
        "tl" => "Tagalog",
        "tk" => "Turkmen",
        "tr" => "Turkish",
        "ug" => "Uyghur",
        "uk" => "Ukrainian",
        "ur" => "Urdu",
        "uz" => "Uzbek",
        "vi" => "Vietnamese",
        "yi" => "Yiddish",
        "zh" => "Chinese",
        "zu" => "Zulu",
        _ => return code.to_string(),
    }
    .to_string()
}

pub fn deepl_source(tag: &LanguageTag) -> String {
    let base = tag.base_code().to_ascii_uppercase();
    match base.as_str() {
        "ZH" => "ZH".to_string(),
        "EN" => "EN".to_string(),
        "PT" => "PT".to_string(),
        _ => base,
    }
}

pub fn deepl_target(tag: &LanguageTag) -> String {
    let normalized = normalize_code(tag.as_str());
    match normalized.as_str() {
        "en" | "en-us" | "en-gb" => {
            if normalized == "en-gb" {
                "EN-GB".to_string()
            } else {
                "EN-US".to_string()
            }
        }
        "pt" | "pt-br" => "PT-BR".to_string(),
        "pt-pt" => "PT-PT".to_string(),
        "zh" | "zh-cn" => "ZH-HANS".to_string(),
        "zh-tw" => "ZH-HANT".to_string(),
        _ => tag.base_code().to_ascii_uppercase(),
    }
}

pub fn google_code(tag: &LanguageTag) -> String {
    match normalize_code(tag.as_str()).as_str() {
        "zh-cn" => "zh-CN".to_string(),
        "zh-tw" => "zh-TW".to_string(),
        other => other.to_string(),
    }
}

pub fn libretranslate_code(tag: &LanguageTag) -> String {
    let normalized = normalize_code(tag.as_str());
    match normalized.as_str() {
        "zh-cn" => "zh".to_string(),
        "zh-tw" => "zt".to_string(),
        other => other.split('-').next().unwrap_or(other).to_string(),
    }
}

pub fn prompt_language_name(
    source: Option<&LanguageTag>,
    target: &LanguageTag,
) -> (String, String) {
    let source = source
        .map(|tag| format!("{} ({})", tag.display_name(), tag.as_str()))
        .unwrap_or_else(|| "the detected source language (auto-detect)".to_string());
    let target = format!("{} ({})", target.display_name(), target.as_str());
    (source, target)
}

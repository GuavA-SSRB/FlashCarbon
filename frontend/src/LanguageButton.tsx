import { setLanguage, useLanguage } from "./i18n";

export function LanguageButton() {
  const english = useLanguage() === "en";
  const target = english ? "zh-Hant" : "en";
  return (
    <button
      type="button"
      className="language"
      lang={target}
      onClick={(event) => {
        event.stopPropagation();
        setLanguage(target);
      }}
    >
      {english ? "繁體中文" : "English"}
    </button>
  );
}

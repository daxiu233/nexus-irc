// Applies the saved theme before the app bundle loads so dark mode never
// flashes white. Kept as a same-origin file because the CSP forbids inline
// scripts. Mirrors src/lib/theme.ts (key "nexus.theme").
(function () {
  try {
    var saved = window.localStorage.getItem("nexus.theme");
    var preference = saved === "light" || saved === "dark" ? saved : "system";
    var dark =
      preference === "dark" ||
      (preference === "system" &&
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    var root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.themePreference = preference;
    root.style.colorScheme = dark ? "dark" : "light";
    root.style.backgroundColor = dark ? "#1a1a1c" : "#f1f1f3";
  } catch (error) {
    // Fall back to the prefers-color-scheme styles in index.html.
  }
})();

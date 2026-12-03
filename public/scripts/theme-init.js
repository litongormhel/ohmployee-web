(function () {
  try {
    var stored = localStorage.getItem("ohmployee_theme_mode");
    var storedFont = localStorage.getItem("ohm_font_preference") || "Inter";
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    var theme = stored || "light";
    var isDark = theme === "dark" || (theme === "system" && prefersDark);
    var root = document.documentElement;
    root.setAttribute("data-theme", theme);
    root.setAttribute("data-resolved-theme", isDark ? "dark" : "light");
    root.style.colorScheme = isDark ? "dark" : "light";
    root.setAttribute("data-font", storedFont);
    if (isDark) {
      root.classList.add("dark");
      root.classList.remove("light");
    } else {
      root.classList.add("light");
      root.classList.remove("dark");
    }
  } catch {
    // ignore storage/matchMedia errors in restricted contexts
  }
})();

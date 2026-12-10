/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/landing/*.tsx",
    "./src/landing/client/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: "var(--buzz-ink)",
        slate: "var(--buzz-muted)",
        mist: "var(--buzz-paper)",
        tint: "var(--buzz-tint)",
        line: "var(--buzz-line)",
        honey: "var(--buzz-honey)",
        "honey-hover": "var(--buzz-honey-hover)",
        "on-honey": "var(--buzz-on-honey)",
        link: "var(--buzz-link)",
      },
      borderRadius: { card: "30px" },
    },
  },
  plugins: [],
};

import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#07090D",
          900: "#0C1017",
          850: "#111722",
          800: "#17202E",
          700: "#223044",
        },
        signal: {
          mint: "#14F195",
          amber: "#F5B742",
          crimson: "#FF5C77",
          cyan: "#38BDF8",
        },
      },
      fontFamily: {
        mono: [
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "Liberation Mono",
          "monospace",
        ],
      },
    },
  },
  plugins: [],
};

export default config;

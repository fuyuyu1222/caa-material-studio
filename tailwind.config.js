/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', '"Helvetica Neue"', '"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei"', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"SF Mono"', 'ui-monospace', 'monospace'],
      },
      colors: {
        swiss: {
          paper: '#F6F6F4',
          surface: '#FFFFFF',
          subtle: '#EFEFEC',
          ink: '#111111',
          muted: '#666664',
          line: '#E2E2DE',
          lineStrong: '#C9C9C3',
          cobalt: '#2546F0',
          cobaltHover: '#1D3AD8',
          cobaltSoft: '#EEF1FE',
          cut: '#DC2626',
          score: '#2563EB',
          engrave: '#15803D',
        },
      },
    },
  },
  plugins: [],
};

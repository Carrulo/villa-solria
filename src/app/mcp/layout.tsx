import '../globals.css';

export const metadata = { title: 'Villa Solria · Assistente', robots: { index: false, follow: false } };

export default function McpLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt">
      <body>{children}</body>
    </html>
  );
}

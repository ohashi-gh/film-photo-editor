export const metadata = {
  title: "Film Photo Editor",
  description: "フィルムスキャン写真のメタデータ編集アプリ",
};

export default function RootLayout({ children }) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}

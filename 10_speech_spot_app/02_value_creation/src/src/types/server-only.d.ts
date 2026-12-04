// サーバーだけのモジュールの印 (`import 'server-only'`)。Next が内に持つので package は足さない (#73)。
// 型の検査で、副作用だけの import が解けないと読まれないように宣言する
declare module 'server-only';

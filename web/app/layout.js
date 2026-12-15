import './style.css';
export const metadata={title:'页摘 · 账号中心',description:'管理阅读收藏、同步设备和账号。',icons:{icon:'/icon.png'},robots:{index:false,follow:false}};
export default function Layout({children}) {
  return <html lang="zh-CN"><body>{children}</body></html>
}

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Outlet, Route, Routes } from 'react-router-dom';
import { AdminLayout, AdminOrder, AdminOrders, AdminProducts } from './admin/Admin.tsx';
import { MyOrders, OrderPage } from './pages/OrderPage.tsx';
import { Catalog, Checkout } from './pages/Shop.tsx';
import { Empty } from './ui.tsx';
import './styles.css';

const Layout = () => (
  <>
    <a className="skip" href="#conteudo">Pular para o conteúdo</a>
    <header className="site">
      <Link className="brand" to="/">Cereja Café</Link>
      <nav aria-label="Principal"><NavLink to="/" end>Loja</NavLink><NavLink to="/pedidos">Meus pedidos</NavLink><NavLink to="/admin">Administração</NavLink></nav>
    </header>
    <main id="conteudo"><Outlet /></main>
  </>
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Catalog />} />
          <Route path="checkout" element={<Checkout />} />
          <Route path="pedidos" element={<MyOrders />} />
          <Route path="pedidos/:id" element={<OrderPage />} />
          <Route path="admin" element={<AdminLayout />}>
            <Route index element={<AdminOrders />} />
            <Route path="pedidos/:id" element={<AdminOrder />} />
            <Route path="produtos" element={<AdminProducts />} />
          </Route>
          <Route path="*" element={<Empty><h1>Página não encontrada</h1><Link className="btn" to="/">Ir para a loja</Link></Empty>} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);

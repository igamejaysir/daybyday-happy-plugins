import { createApp } from 'vue';
import ArcoVue from '@arco-design/web-vue';
import '@arco-design/web-vue/dist/arco.css';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import './styles/main.css';

const routes = [
  { path: '/', redirect: '/admin' },
  { path: '/admin', name: 'config', component: () => import('./views/ConfigView.vue') },
  { path: '/admin/knowledge', name: 'knowledge', component: () => import('./views/KnowledgeView.vue') },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

const app = createApp(App);
app.use(ArcoVue);
app.use(router);
app.mount('#app');

import {Routes} from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    title: 'A7 Music — Web Player',
    loadComponent: () => import('./pages/listen').then((m) => m.ListenPage),
  },
  {
    path: 'privacy',
    title: 'Privacy Policy — A7 Music',
    loadComponent: () => import('./pages/privacy').then((m) => m.PrivacyPage),
  },
  {
    path: 'terms',
    title: 'Terms of Service — A7 Music',
    loadComponent: () => import('./pages/terms').then((m) => m.TermsPage),
  },
  // Clean backwards-compatible redirects for any legacy bookmarks or old shared links
  {
    path: 'listen',
    redirectTo: '',
    pathMatch: 'full',
  },
  {
    path: 'overview',
    redirectTo: '',
    pathMatch: 'full',
  },
  {
    path: '**',
    redirectTo: '',
  },
];

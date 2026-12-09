import {Routes} from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: 'A7 Music — Your music. Pure liquid glass.',
    loadComponent: () => import('./pages/overview').then((m) => m.OverviewPage),
  },
  {
    path: 'listen',
    title: 'Web Player — A7 Music',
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
  {
    path: '**',
    redirectTo: '',
  },
];

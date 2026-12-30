import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter } from '@angular/router';
import { providePrimeNG } from 'primeng/config';
import { definePreset } from '@primeuix/themes';
import Aura from '@primeuix/themes/aura';
import { MessageService } from 'primeng/api';

import { routes } from './app.routes';

export const BlenderPreset = definePreset(Aura, {
  semantic: {
    primary: {
      50: '#eef3fa',
      100: '#d7e3f4',
      200: '#b3c9e9',
      300: '#85a9db',
      400: '#5680c2',
      500: '#4772b3',
      600: '#395c94',
      700: '#2f4b78',
      800: '#293f63',
      900: '#253754',
      950: '#182338',
    },
    colorScheme: {
      dark: {
        surface: {
          0: '#ffffff',
          50: '#f2f2f2',
          100: '#dcdcdc',
          200: '#bdbdbd',
          300: '#9e9e9e',
          400: '#7a7a7a',
          500: '#545454',
          600: '#3d3d3d',
          700: '#303030',
          800: '#262626',
          900: '#1d1d1d',
          950: '#141414',
        },
      },
    },
  },
});

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    providePrimeNG({
      theme: {
        preset: BlenderPreset,
        options: {
          darkModeSelector: '.app-dark',
        },
      },
    }),
    MessageService,
  ],
};

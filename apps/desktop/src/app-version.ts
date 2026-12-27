import appPackage from '../package.json';

/** A única fonte da versão exibida e empacotada é o package.json do desktop. */
export const APP_VERSION = appPackage.version;
export const APP_TITLE = 'Ideal Virtual Manager v' + APP_VERSION;

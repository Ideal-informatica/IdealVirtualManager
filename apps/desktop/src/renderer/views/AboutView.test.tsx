import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import appPackage from '../../../package.json';
import { AboutView } from './AboutView';

describe('versão exibida na tela Sobre', () => {
  it('usa automaticamente a versão definida no package.json do Desktop', () => {
    render(<AboutView />);

    expect(screen.getByText(`Ideal Virtual Manager · versão ${appPackage.version}`)).toBeTruthy();
    expect(screen.getByText(appPackage.version)).toBeTruthy();
    expect(screen.getByText(`Ideal Virtual Manager · v${appPackage.version}`)).toBeTruthy();
  });
});

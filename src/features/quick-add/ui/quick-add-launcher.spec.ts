import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { QuickAddLauncher } from './quick-add-launcher';

@Component({ template: '' })
class Page {}

describe('floating quick add button', () => {
  let page: HTMLElement;

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [QuickAddLauncher], providers: [provideRouter([{ path: '**', component: Page }])] });
    await TestBed.compileComponents();
    page = document.createElement('div');
    Object.defineProperties(page, { clientHeight: { value: 600 }, scrollHeight: { value: 2000 } });
    document.body.append(page);
  });
  afterEach(() => page.remove());

  async function launcher() {
    await TestBed.inject(Router).navigateByUrl('/user/dashboard');
    return TestBed.createComponent(QuickAddLauncher).componentInstance;
  }
  function scrollTo(top: number, element = page) {
    element.scrollTop = top;
    element.dispatchEvent(new Event('scroll'));
  }

  it('slides away while scrolling down, and is back going up, at the end and on the next page', async () => {
    const button = await launcher();
    expect(button.away()).toBe(false);
    scrollTo(100);
    expect(button.away()).toBe(true);
    scrollTo(98);
    expect(button.away()).toBe(true);
    scrollTo(60);
    expect(button.away()).toBe(false);
    scrollTo(1000);
    expect(button.away()).toBe(true);
    scrollTo(1400);
    expect(button.away()).toBe(false);
    scrollTo(900);
    scrollTo(1000);
    expect(button.away()).toBe(true);
    await TestBed.inject(Router).navigateByUrl('/user/budgets');
    expect(button.visible()).toBe(true);
    expect(button.away()).toBe(false);
  });

  it('ignores scrolling inside pop-ups', async () => {
    const button = await launcher();
    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';
    const list = document.createElement('div');
    Object.defineProperties(list, { clientHeight: { value: 100 }, scrollHeight: { value: 900 } });
    overlay.append(list);
    document.body.append(overlay);
    scrollTo(300, list);
    expect(button.away()).toBe(false);
    overlay.remove();
  });
});

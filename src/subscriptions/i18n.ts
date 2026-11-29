import * as vscode from 'vscode';
import en from './en.json';
import ar from './ar.json';
export const arabic = vscode.env.language.toLowerCase().startsWith('ar');
export const strings = arabic ? ar : en;

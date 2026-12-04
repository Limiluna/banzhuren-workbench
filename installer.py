# -*- coding: utf-8 -*-
"""
班主任工作台 · 安装向导
- 五步安装向导（欢迎 → 目录 → 快捷方式 → 安装 → 完成）
- 创建桌面 / 开始菜单快捷方式
- 写入注册表卸载项，出现在「系统设置 → 应用和功能」
- 卸载 / 覆盖安装 / 在线更新 都完整保留「工作台数据」，绝不删除老师的记录
- 支持 --silent "目录" 静默安装，供程序内自动更新调用
"""
import os
import shutil
import subprocess
import sys
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import winreg

APP_NAME = '班主任工作台'
EXE_NAME = '班主任工作台.exe'
INSTALLER_NAME = '班主任工作台_安装包.exe'
APP_VERSION = '1.3.0'
PUBLISHER = '班主任工作台'
LOCAL = os.environ.get('LOCALAPPDATA') or os.path.expanduser('~')
DEFAULT_DIR = os.path.join(LOCAL, 'Programs', APP_NAME)
UNINSTALL_KEY = r'Software\Microsoft\Windows\CurrentVersion\Uninstall\班主任工作台'


def resource_path(name):
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, name)


def make_shortcut(target, shortcut, workdir, icon=None):
    ico = icon or target
    ps = (
        "$W = New-Object -ComObject WScript.Shell; "
        "$S = $W.CreateShortcut('%s'); "
        "$S.TargetPath = '%s'; "
        "$S.WorkingDirectory = '%s'; "
        "$S.IconLocation = '%s,0'; "
        "$S.Save()"
    ) % (shortcut, target, workdir, ico)
    subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps],
                   capture_output=True, creationflags=0x08000000)


def write_registry(target_dir):
    try:
        k = winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY)
        winreg.SetValueEx(k, 'DisplayName', 0, winreg.REG_SZ, APP_NAME)
        winreg.SetValueEx(k, 'DisplayVersion', 0, winreg.REG_SZ, APP_VERSION)
        winreg.SetValueEx(k, 'Publisher', 0, winreg.REG_SZ, PUBLISHER)
        winreg.SetValueEx(k, 'DisplayIcon', 0, winreg.REG_SZ,
                          os.path.join(target_dir, EXE_NAME) + ',0')
        winreg.SetValueEx(k, 'UninstallString', 0, winreg.REG_SZ,
                          '"%s"' % os.path.join(target_dir, '卸载.bat'))
        try:
            winreg.SetValueEx(k, 'EstimatedSize', 0, winreg.REG_DWORD,
                              int(os.path.getsize(os.path.join(target_dir, EXE_NAME)) / 1024))
        except Exception:
            pass
        winreg.CloseKey(k)
    except Exception as e:
        print('写注册表失败:', e)


def write_uninstaller(target_dir):
    bat = os.path.join(target_dir, '卸载.bat')
    content = (
        '@echo off\r\n'
        'chcp 65001 >nul\r\n'
        'title 卸载 ' + APP_NAME + '\r\n'
        'echo.\r\n'
        'echo   正在卸载 ' + APP_NAME + ' ...\r\n'
        'echo.\r\n'
        'taskkill /F /IM "' + EXE_NAME + '" >nul 2>&1\r\n'
        'timeout /t 2 >nul\r\n'
        'del "%%~dp0' + EXE_NAME + '" >nul 2>&1\r\n'
        'del "%%USERPROFILE%%\\Desktop\\' + APP_NAME + '.lnk" >nul 2>&1\r\n'
        'rmdir /s /q "%%APPDATA%%\\Microsoft\\Windows\\Start Menu\\Programs\\' + APP_NAME + '" >nul 2>&1\r\n'
        'reg delete "HKCU\\' + UNINSTALL_KEY + '" /f >nul 2>&1\r\n'
        'echo   ✅ 程序已卸载。\r\n'
        'echo.\r\n'
        'echo   【重要】你的数据完整保留在下面这个文件夹：\r\n'
        'echo   %%~dp0工作台数据\r\n'
        'echo   重新安装后数据会自动接上，不会丢失。\r\n'
        'echo.\r\n'
        'echo   如要彻底删除数据，请手动删除上面的文件夹。\r\n'
        'echo.\r\n'
        'start "" /b cmd /c "timeout /t 3 >nul & del /q \"%%~f0\""\r\n'
        'pause\r\n'
    )
    with open(bat, 'w', encoding='utf-8') as f:
        f.write(content)


def perform_install(target, desktop=True, startmenu=True):
    """只覆盖 exe，从不触碰『工作台数据』。"""
    src = resource_path(EXE_NAME)
    if not os.path.exists(src):
        raise FileNotFoundError('安装包损坏，找不到主程序文件。')
    os.makedirs(target, exist_ok=True)
    dst = os.path.join(target, EXE_NAME)
    shutil.copy2(src, dst)
    write_uninstaller(target)
    write_registry(target)

    sm = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft',
                      'Windows', 'Start Menu', 'Programs', APP_NAME)
    if startmenu:
        os.makedirs(sm, exist_ok=True)
        make_shortcut(dst, os.path.join(sm, APP_NAME + '.lnk'), target)
        make_shortcut(os.path.join(target, '卸载.bat'),
                      os.path.join(sm, '卸载 ' + APP_NAME + '.lnk'), target)
    elif os.path.isdir(sm):
        shutil.rmtree(sm, ignore_errors=True)

    if desktop:
        desk = os.path.join(os.environ.get('USERPROFILE', ''), 'Desktop')
        if os.path.isdir(desk):
            make_shortcut(dst, os.path.join(desk, APP_NAME + '.lnk'), target)
    return dst


class Installer(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title(APP_NAME + ' 安装向导')
        self.geometry('640x480')
        self.resizable(False, False)
        self.configure(bg='#F7F8FA')
        ico = resource_path('app-icon.ico')
        if os.path.isfile(ico):
            try:
                self.iconbitmap(ico)
            except Exception:
                pass
        self.installed_path = None
        self.step = 0
        self.frames = []
        self._build()

    def _build(self):
        container = tk.Frame(self, bg='#F7F8FA')
        container.pack(fill='both', expand=True)

        # 1 欢迎
        f1 = tk.Frame(container, bg='#F7F8FA')
        tk.Label(f1, text=APP_NAME, font=('Microsoft YaHei', 26, 'bold'),
                 fg='#3D6B8E', bg='#F7F8FA').pack(pady=(58, 6))
        tk.Label(f1, text='安装向导  ·  版本 ' + APP_VERSION,
                 font=('Microsoft YaHei', 11), fg='#7A879C', bg='#F7F8FA').pack()
        tk.Label(f1, text='\n班主任日常工作的单机工作台\n'
                          '学生档案 · 考勤请假 · 违纪谈话 · 心理关怀 · 台账导出',
                 font=('Microsoft YaHei', 11), fg='#46536A', bg='#F7F8FA',
                 justify='center').pack(pady=(22, 0))
        tk.Label(f1, text='\n✔ 数据只保存在本机，不上传云端\n'
                          '✔ 卸载 / 重装 / 在线更新都不会丢失已录入的数据\n'
                          '✔ 可在「设置 → 应用 → 已安装的应用」里卸载',
                 font=('Microsoft YaHei', 10), fg='#7A8A6B', bg='#F7F8FA',
                 justify='left').pack(pady=(24, 0))
        self.frames.append(f1)

        # 2 目录
        f2 = tk.Frame(container, bg='#F7F8FA')
        tk.Label(f2, text='选择安装位置', font=('Microsoft YaHei', 16, 'bold'),
                 fg='#34435A', bg='#F7F8FA').pack(anchor='w', padx=40, pady=(38, 6))
        tk.Label(f2, text='程序装在这里，你的数据保存在其中的「工作台数据」子文件夹：',
                 font=('Microsoft YaHei', 9), fg='#7A879C', bg='#F7F8FA').pack(anchor='w', padx=40)
        row = tk.Frame(f2, bg='#F7F8FA')
        row.pack(fill='x', padx=40, pady=(14, 0))
        self.path_var = tk.StringVar(value=DEFAULT_DIR)
        tk.Entry(row, textvariable=self.path_var, font=('Microsoft YaHei', 10)
                 ).pack(side='left', fill='x', expand=True, ipady=5)
        tk.Button(row, text='浏览…', command=self.choose_dir,
                  font=('Microsoft YaHei', 9), width=8).pack(side='left', padx=(8, 0))
        tk.Label(f2, text='建议保持默认位置。以后重新安装到同一位置，数据会自动接上。',
                 font=('Microsoft YaHei', 9), fg='#A7B0C2', bg='#F7F8FA',
                 wraplength=550, justify='left').pack(anchor='w', padx=40, pady=(18, 0))
        self.frames.append(f2)

        # 3 快捷方式
        f3 = tk.Frame(container, bg='#F7F8FA')
        tk.Label(f3, text='选择快捷方式', font=('Microsoft YaHei', 16, 'bold'),
                 fg='#34435A', bg='#F7F8FA').pack(anchor='w', padx=40, pady=(38, 14))
        self.desktop_var = tk.BooleanVar(value=True)
        self.sm_var = tk.BooleanVar(value=True)
        tk.Checkbutton(f3, text='在桌面创建快捷方式', variable=self.desktop_var,
                       font=('Microsoft YaHei', 11), bg='#F7F8FA',
                       activebackground='#F7F8FA').pack(anchor='w', padx=52, pady=6)
        tk.Checkbutton(f3, text='在开始菜单创建快捷方式', variable=self.sm_var,
                       font=('Microsoft YaHei', 11), bg='#F7F8FA',
                       activebackground='#F7F8FA').pack(anchor='w', padx=52, pady=6)
        tk.Label(f3, text='\n安装后会出现在「设置 → 应用 → 已安装的应用」中，可随时卸载。\n'
                          '卸载只删除程序，你的数据和记录会被完整保留。\n\n'
                          '程序内置「检查更新」，以后有新版本会在设置页提示。',
                 font=('Microsoft YaHei', 10), fg='#6B7A8F', bg='#F7F8FA',
                 justify='left', wraplength=540).pack(anchor='w', padx=40, pady=(24, 0))
        self.frames.append(f3)

        # 4 安装中
        f4 = tk.Frame(container, bg='#F7F8FA')
        tk.Label(f4, text='正在安装', font=('Microsoft YaHei', 16, 'bold'),
                 fg='#34435A', bg='#F7F8FA').pack(anchor='w', padx=40, pady=(56, 10))
        self.status = tk.Label(f4, text='准备安装…', font=('Microsoft YaHei', 10),
                               fg='#6B7A8F', bg='#F7F8FA')
        self.status.pack(anchor='w', padx=40, pady=(6, 16))
        self.progress = ttk.Progressbar(f4, length=560, mode='determinate')
        self.progress.pack(padx=40)
        self.frames.append(f4)

        # 5 完成
        f5 = tk.Frame(container, bg='#F7F8FA')
        tk.Label(f5, text='✅ 安装完成', font=('Microsoft YaHei', 22, 'bold'),
                 fg='#1F9D78', bg='#F7F8FA').pack(pady=(64, 10))
        self.done_label = tk.Label(f5, text='', font=('Microsoft YaHei', 10),
                                   fg='#6B7A8F', bg='#F7F8FA',
                                   wraplength=540, justify='center')
        self.done_label.pack(pady=(6, 0))
        self.frames.append(f5)

        for fr in self.frames:
            fr.place(x=0, y=0, width=640, height=430)

        bar = tk.Frame(self, bg='#F0F2F5')
        bar.pack(side='bottom', fill='x', pady=(0, 0), ipady=6)
        self.next_btn = tk.Button(bar, text='下一步', command=self.next,
                                  font=('Microsoft YaHei', 10, 'bold'),
                                  bg='#3D6B8E', fg='white', width=13,
                                  activebackground='#315A79', activeforeground='white',
                                  relief='flat', bd=0)
        self.next_btn.pack(side='right', padx=(6, 22))
        self.prev_btn = tk.Button(bar, text='上一步', command=self.prev,
                                  font=('Microsoft YaHei', 10), width=10,
                                  relief='flat', bd=0)
        self.prev_btn.pack(side='right', padx=(6, 0))
        self.cancel_btn = tk.Button(bar, text='取消', command=self.destroy,
                                    font=('Microsoft YaHei', 9), width=8,
                                    relief='flat', bd=0, fg='#8A94A6')
        self.cancel_btn.pack(side='left', padx=22)

        self.show(0)

    def show(self, i):
        self.step = i
        self.frames[i].tkraise()
        self.prev_btn.config(state='disabled' if i <= 0 else 'normal')
        if i == 3:
            self.next_btn.pack_forget()
        else:
            if not self.next_btn.winfo_ismapped():
                self.next_btn.pack(side='right', padx=(6, 22))
        self.next_btn.config(text=['下一步', '下一步', '开始安装', '', '完成'][i])

    def prev(self):
        if self.step > 0 and self.step != 3:
            self.show(self.step - 1)

    def next(self):
        if self.step == 4:
            self.finish()
            return
        if self.step == 1 and not self.path_var.get().strip():
            messagebox.showwarning('提示', '请选择安装目录')
            return
        if self.step == 2:
            self.do_install()
            return
        self.show(self.step + 1)

    def choose_dir(self):
        d = filedialog.askdirectory(title='选择安装目录',
                                    initialdir=os.path.dirname(DEFAULT_DIR))
        if d:
            self.path_var.set(os.path.join(d, APP_NAME))

    def do_install(self):
        target = self.path_var.get().strip()
        self.show(3)
        self.progress['value'] = 20
        self.status.config(text='正在复制程序文件…')
        self.update()
        try:
            exe_path = perform_install(target, self.desktop_var.get(), self.sm_var.get())
            self.progress['value'] = 100
            self.installed_path = exe_path
            self.status.config(text='安装完成', fg='#1F9D78')
            self.done_label.config(
                text='安装位置：%s\n\n你的数据保存在「工作台数据」文件夹，\n'
                     '以后重装或在线更新都会被完整保留。' % target)
            self.after(500, lambda: self.show(4))
        except Exception as e:
            messagebox.showerror('安装失败', '%s\n\n请换一个目录重试。' % e)
            self.show(2)

    def finish(self):
        if self.installed_path and messagebox.askyesno(
                '安装完成', '是否立即启动 ' + APP_NAME + '？'):
            try:
                subprocess.Popen([self.installed_path],
                                 cwd=os.path.dirname(self.installed_path),
                                 creationflags=0x08000000)
            except Exception as e:
                messagebox.showerror('启动失败', str(e))
        self.destroy()


if __name__ == '__main__':
    if len(sys.argv) >= 3 and sys.argv[1] == '--silent':
        try:
            exe_path = perform_install(sys.argv[2], desktop=True, startmenu=True)
            print('安装完成:', exe_path)
        except Exception as e:
            print('安装失败:', e)
            sys.exit(1)
    else:
        Installer().mainloop()

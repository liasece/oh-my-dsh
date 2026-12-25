#!/usr/bin/env python3
"""将旧 profile 的顶层峰谷配置和三个旧包迁移到 oh-my-dsh。

请先退出 DSH，备份 cordis.patch.yml 和 package.json。仅支持旧 profile 的
顶层「- id:」行和两空格缩进的配置，不处理 bundle 自身的 insert 补丁。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

NEW_ID = 'oh-my-dsh'
OLD_IDS = ('peak-valley-model', 'dsh-peak-valley-model')
OLD_PACKAGES = ('dsh-peak-valley-model', 'dsh-prompt-candidates', 'dsh-prompt-history')
SOURCE = 'link:' + str(Path(__file__).resolve().parent.parent)


def check_sessions(value: str, children: list[str]) -> None:
    """只迁移可核对的会话开关表，拒绝空值、列表和非布尔值。"""
    entries = [line for line in children if line.strip() and not line.lstrip().startswith('#')]
    if value:
        if entries or not (value.startswith('{') and value.endswith('}')):
            raise ValueError('sessions 应是会话开关表')
        content = value[1:-1].strip()
        entries = content.split(',') if content else []
    elif not entries:
        raise ValueError('空会话表应写成 sessions: {}')
    elif any(not re.match(r'^      \S', entry) for entry in entries):
        raise ValueError('sessions 中的会话开关缩进不正确')
    seen = set()
    for entry in entries:
        match = re.fullmatch(r"""\s*(['"]?)([\w.-]+)\1:\s*(?:true|false)\s*(?:#.*)?""", entry)
        if not match or match[2] in seen:
            raise ValueError('sessions 内有重复的会话或无效的开关')
        seen.add(match[2])


def peak_config(lines: list[str]) -> list[str]:
    """保留原有字段及其子行，旧 enabled 和 timeline 的语义已废弃。"""
    fields = {}
    key = None
    for line in lines:
        if not line.strip() or line.lstrip().startswith('#'):
            if key:
                fields[key].append(line)
            continue
        if line.startswith('      ') or (key in ('timeline', 'peakWindows') and line.startswith('    - ')):
            if not key:
                raise ValueError('峰谷配置缩进不正确')
            fields[key].append(line)
            continue
        match = re.fullmatch(r'    ([\w-]+):(?:[ \t]+(.*))?', line.rstrip())
        if not match or match[1] in fields:
            raise ValueError('峰谷配置字段重复或格式不支持')
        key = match[1]
        fields[key] = [line]
    if 'sessions' not in fields:
        raise ValueError('旧配置里没有 sessions，无法确认开关状态')
    header, *children = fields['sessions']
    check_sessions(header.split(':', 1)[1].split('#', 1)[0].strip(), children)
    return ['  ' + line for key, block in fields.items() if key not in ('enabled', 'timeline')
            for line in block if line.strip()]


def migrate_patch(text: str) -> str:
    lines = text.splitlines(keepends=True)
    starts = []
    for index, line in enumerate(lines):
        match = re.fullmatch(r"""( *)- id: +(['"]?)([\w-]+)\2(?: +#.*)?""", line.rstrip())
        if not match:
            continue
        if match[3] == NEW_ID:
            raise ValueError('补丁已有 oh-my-dsh，请先核对现有配置')
        if match[3] in ('prompt-candidates', 'prompt-history', *OLD_PACKAGES[1:]):
            raise ValueError('补丁另有候选或历史配置行，需要手动合并')
        if match[3] in OLD_IDS:
            if match[1]:
                raise ValueError('仅支持顶层的峰谷配置行')
            starts.append(index)
    if len(starts) != 1:
        raise ValueError('需要且只能有一个旧峰谷配置行')
    start = starts[0]
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith('- ')), len(lines))
    row = lines[start + 1:end]
    configs = [i for i, line in enumerate(row) if re.match(r'^  config:', line)]
    if len(configs) != 1 or not re.fullmatch(r'  config:(?: +#.*)?', row[configs[0]].rstrip()):
        raise ValueError('需要且只能有一个分行的 config 配置')
    body_start = configs[0] + 1
    body_end = body_start
    while body_end < len(row):
        line = row[body_end]
        if line.strip() and not line.lstrip().startswith('#') and not line.startswith('    '):
            if not re.match(r'^  [\w-]+:', line):
                raise ValueError('config 缩进或结构不支持')
            break
        body_end += 1
    body = peak_config(row[body_start:body_end])
    newline = '\r\n' if lines[start].endswith('\r\n') else '\n'
    # 只替换 config 的值，行级的 disabled 等选项仍归 Cordis。
    row[body_start:body_end] = [
        '    peakValley:' + newline, '      enabled: true' + newline,
        *(line.rstrip('\r\n') + newline for line in body),
        '    candidates:' + newline, '      enabled: true' + newline,
        '      maxSuggestions: 2' + newline, '      historyMessages: 12' + newline,
    ]
    row = [line for line in row if not line.startswith('  name:')]
    header = [f'- id: {NEW_ID}{newline}', f'  name: {NEW_ID}{newline}']
    return ''.join(lines[:start] + header + row + lines[end:])


def migrate_package(text: str) -> str:
    data = json.loads(text)
    if not isinstance(data, dict) or not isinstance(data.get('dependencies', {}), dict):
        raise ValueError('package.json 或 dependencies 不是对象')
    dependencies = data.setdefault('dependencies', {})
    dsh = data.get('dsh')
    profile = dsh.get('profile') if isinstance(dsh, dict) else None
    bundles = profile.get('bundles') if isinstance(profile, dict) else None
    if not isinstance(bundles, list) or not all(isinstance(item, str) for item in bundles):
        raise ValueError('package.json 的 dsh.profile.bundles 必须是包名列表')
    if not any(item in OLD_PACKAGES for item in bundles):
        raise ValueError('dsh.profile.bundles 中没有旧插件')
    if NEW_ID in dependencies and dependencies[NEW_ID] != SOURCE:
        raise ValueError('已存在来源不同的 oh-my-dsh 依赖')
    for package in OLD_PACKAGES:
        dependencies.pop(package, None)
    dependencies[NEW_ID] = SOURCE
    merged = []
    for item in bundles:
        if item in OLD_PACKAGES or item == NEW_ID:
            if NEW_ID in merged:
                continue
            item = NEW_ID
        merged.append(item)
    profile['bundles'] = merged
    return json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + '\n'


def migrate(profile: Path, dry_run: bool) -> None:
    patch = profile / 'cordis.patch.yml'
    package = profile / 'package.json'
    for path in (patch, package):
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'{path} 必须是普通文件')
    original = {path: path.read_bytes() for path in (patch, package)}
    updated = {
        patch: migrate_patch(original[patch].decode('utf-8')).encode('utf-8'),
        package: migrate_package(original[package].decode('utf-8')).encode('utf-8'),
    }
    if dry_run:
        return

    # 同目录准备好两个文件再替换。两个文件无法一次原子提交，第二次替换失败就恢复补丁。
    with TemporaryDirectory(dir=profile, prefix='.oh-my-dsh-') as directory:
        temp = Path(directory)
        backup = temp / 'original'
        shutil.copy2(patch, backup)
        for path, content in updated.items():
            staged = temp / path.name
            staged.write_bytes(content)
            shutil.copymode(path, staged)
        if any(path.is_symlink() or path.read_bytes() != before for path, before in original.items()):
            raise ValueError('准备迁移时配置发生变化，请重新核对')
        os.replace(temp / patch.name, patch)
        try:
            os.replace(temp / package.name, package)
        except BaseException:
            os.replace(backup, patch)
            raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('profile', type=Path, help='旧 profile 目录')
    parser.add_argument('--dry-run', action='store_true', help='检查两个文件，不写入')
    args = parser.parse_args()
    profile = args.profile.expanduser()
    try:
        migrate(profile, args.dry_run)
    except (OSError, ValueError) as error:
        raise SystemExit(f'迁移失败：{error}') from None
    print(f'预检通过，未写入：{profile}' if args.dry_run else f'迁移完成：{profile}')


if __name__ == '__main__':
    main()

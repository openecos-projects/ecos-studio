#!/usr/bin/env python3
"""Extract the pinned Kepler package without installing external filesystem links."""

import argparse
import os
from pathlib import Path, PurePosixPath
import re
import tarfile


def symlink_filter(member, destination):
    """Sanitize a symlink with its target checked against the link's directory.

    tarfile.data_filter resolves symlink targets against the extraction
    root on some interpreters (e.g. CPython 3.10.12) instead of the
    directory containing the link. The Kepler bundle carries
    lib/python3.10/config-*/libpython3.10.so -> ../../x86_64-linux-gnu/...:
    in-tree under the documented semantics, wrongly reported as escaping
    under the buggy one. Validate the target here, then let data_filter
    sanitize the remaining attributes through a harmless probe link so
    extraction behaves the same on every interpreter.
    """
    link = PurePosixPath(member.linkname)
    if link.is_absolute():
        raise tarfile.AbsoluteLinkError(member)
    resolved = PurePosixPath(os.path.normpath(PurePosixPath(member.name).parent / link))
    if resolved == PurePosixPath(".") or ".." in resolved.parts:
        raise tarfile.LinkOutsideDestinationError(member, str(resolved))
    sanitized = tarfile.data_filter(member.replace(linkname="probe"), destination)
    return sanitized.replace(linkname=member.linkname)


def package_filter(member, destination):
    path = PurePosixPath(member.name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Unsafe Kepler archive member: {member.name}")
    hook = re.fullmatch(r"kepler-formal/lib/(python3\.\d+)/sitecustomize\.py", member.name)
    if member.issym() and hook:
        if member.linkname == f"/etc/{hook.group(1)}/sitecustomize.py":
            print(f"Skipping host-specific Python startup hook: {member.name}")
            return None
    if member.issym():
        return symlink_filter(member, destination)
    return tarfile.data_filter(member, destination)


def extract(archive, destination):
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive) as package:
        package.extractall(destination, filter=package_filter)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    extract(args.archive, args.destination)


if __name__ == "__main__":
    main()

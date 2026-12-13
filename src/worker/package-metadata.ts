import { runCommand } from "./command.js";

export interface PackageMetadata {
  packageName: string;
  version: string;
  architecture: string;
}

export interface PackageMetadataReader {
  read(filePath: string): Promise<PackageMetadata>;
}

export class DpkgPackageMetadataReader implements PackageMetadataReader {
  async read(filePath: string): Promise<PackageMetadata> {
    const result = await runCommand("dpkg-deb", [
      "--showformat=${Package}\\t${Version}\\t${Architecture}\\n",
      "--show",
      filePath
    ]);
    const [packageName, version, architecture] = result.stdout.trim().split("\t");
    if (!packageName || !version || !architecture) {
      throw new Error(`Could not read Debian metadata from ${filePath}`);
    }
    return { packageName, version, architecture };
  }
}

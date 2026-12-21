const IMAGE = /\.(?:png|jpe?g|webp|gif|heic|avif|bmp|tiff?)$/i

export const isImage = (name: string): boolean => IMAGE.test(name)

import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/** The app's own FCM registration token, offered on sign-in and on rotation. */
export class RegisterDeviceDto {
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  token!: string;

  @IsIn(['android', 'ios', 'web'])
  platform!: 'android' | 'ios' | 'web';

  /** Build marker for support, e.g. `1.0 (1)`. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;
}

/** Sign-out: the app gives back the token it registered. */
export class UnregisterDeviceDto {
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  token!: string;
}
